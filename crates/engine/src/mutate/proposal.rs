//! Proposals (I6, H5): created, edited, and discarded through their own revisions without
//! touching their destination, and applied in a patch to the destination, where their
//! mutations run in order exactly as if the patch held them and every check applies.

use cairn_schema::{
    BoundedVec, Domain, Limit, Mutation, PatchTarget, Proposal, ProposalClosing, ProposalDraft,
    ProposalStatus, Record, ReviewItem, RevisionConflict, RevisionOf, Subject, ViolationCode,
    Write,
};

use super::{ARCHIVED_REFUSAL, Session};

/// Applies a proposal create, edit, or discard to the proposal the patch targets.
pub(super) fn apply(session: &mut Session<'_>, mutation: &Mutation) -> Vec<Write> {
    let PatchTarget::Proposal { id, destination } = &session.patch.target else {
        unreachable!("proposal mutations are admitted only in patches to a proposal")
    };
    let existing = session.candidate.proposals.get(id).cloned();
    let revision = session.patch.base_revision.next();
    let inputs = session.inputs;
    if !matches!(mutation, Mutation::CreateProposal { .. })
        && let Some((code, message)) = unfit(existing.as_ref(), destination)
    {
        reject(session, code, message);
        return Vec::new();
    }
    let next = match (mutation, existing) {
        (Mutation::CreateProposal { proposal }, None) => Proposal {
            id: id.clone(),
            destination: destination.clone(),
            revision,
            status: ProposalStatus::Open,
            draft: folded(session, proposal),
            proposing_agent: inputs.actor.agent.clone(),
            created_by: inputs.actor.user.clone(),
            created_at: inputs.at,
            closed: None,
        },
        (Mutation::CreateProposal { .. }, Some(_)) => {
            reject(session, ViolationCode::TargetExists, "the proposal exists");
            return Vec::new();
        }
        (Mutation::EditProposal { proposal }, Some(found)) => Proposal {
            revision,
            draft: folded(session, proposal),
            proposing_agent: inputs.actor.agent.clone(),
            ..found
        },
        (
            Mutation::ExtendProposal {
                destination_revision,
                mutations,
            },
            Some(found),
        ) => {
            let Some(draft) =
                extended(session, &found, *destination_revision, mutations.as_slice())
            else {
                return Vec::new();
            };
            Proposal {
                revision,
                draft,
                proposing_agent: with_agent(&found, inputs),
                ..found
            }
        }
        (Mutation::DiscardProposal {}, Some(found)) => Proposal {
            revision,
            status: ProposalStatus::Discarded,
            closed: Some(closing(inputs)),
            ..found
        },
        (other, _) => unreachable!("{other:?} does not edit a proposal"),
    };
    if !matches!(mutation, Mutation::DiscardProposal {}) && oversize(session, &next) {
        return Vec::new();
    }
    assert_eq!(
        next.revision, revision,
        "a proposal patch advances its revision by one"
    );
    assert_eq!(next.id, *id);
    vec![Write::Put(Record::Proposal(next))]
}

// PRD: H2, C14.
/// Who closes a proposal and when: the user applying it, who confirms it, or discarding it.
fn closing(inputs: &crate::pipeline::ApplyInputs) -> ProposalClosing {
    ProposalClosing {
        by: inputs.actor.user.clone(),
        at: inputs.at,
    }
}

// PRD: I7.
/// The agent applying `found` acts as once `inputs`' actor has written to it: the agent that
/// wrote, else the agent that drafted it, so an agent's mutations in a person's proposal are
/// held to what an agent may do.
fn with_agent(
    found: &Proposal,
    inputs: &crate::pipeline::ApplyInputs,
) -> Option<cairn_schema::AgentId> {
    inputs
        .actor
        .agent
        .clone()
        .or_else(|| found.proposing_agent.clone())
}

/// Why `found`, the proposal an edit, extension, or discard is for, cannot take it: it is
/// missing, belongs to another destination, or is no longer open.
fn unfit(found: Option<&Proposal>, destination: &Domain) -> Option<(ViolationCode, &'static str)> {
    match found {
        None => Some((ViolationCode::TargetMissing, "no such proposal")),
        Some(found) if found.destination != *destination => Some((
            ViolationCode::MutationNotForTarget,
            "the proposal belongs to another destination",
        )),
        Some(found) if found.status != ProposalStatus::Open => Some((
            ViolationCode::ProposalNotOpen,
            "the proposal was applied or discarded",
        )),
        Some(_) => None,
    }
}

/// The draft with `added` at its end, or none when the write is refused: drafted against
/// another destination revision than the proposal (stale), holding a mutation that edits a
/// proposal, or past a proposal's mutation limit.
fn extended(
    session: &mut Session<'_>,
    found: &Proposal,
    destination_revision: cairn_schema::Revision,
    added: &[Mutation],
) -> Option<ProposalDraft> {
    let taken = crate::proposal::Taken::of(&session.candidate, &found.destination);
    let drafted = found.draft.destination_revision;
    if destination_revision != drafted {
        stale_unless(
            session,
            RevisionOf::Domain(found.destination.clone()),
            destination_revision,
            drafted,
        );
        return None;
    }
    let all: Vec<Mutation> = found
        .draft
        .mutations
        .as_slice()
        .iter()
        .chain(added)
        .cloned()
        .collect();
    let (all, mut items) = crate::proposal::fold(&all, found.draft.items.as_slice(), &taken);
    // A proposal saved from a journey that is edited is no longer that journey's structure:
    // it still says where it came from, and a refresh keeps what it holds instead of
    // drafting the save again.
    for item in &mut items {
        if let ReviewItem::SavedFrom { edited, .. } = item {
            *edited = true;
        }
    }
    let Ok(mutations) = BoundedVec::new(all) else {
        reject(
            session,
            ViolationCode::LimitExceeded,
            "the proposal would hold more mutations than a proposal may",
        );
        if let Some(violation) = session.violations.last_mut() {
            violation.limit = Some(cairn_schema::Limit::MutationCountPerPatch);
        }
        return None;
    };
    let draft = &found.draft;
    let Ok(grown) = ProposalDraft::new(
        draft.title.clone(),
        draft.description.clone(),
        draft.destination_revision,
        mutations,
        bounded_items(items),
    ) else {
        reject(
            session,
            ViolationCode::MutationNotForTarget,
            "a proposal's mutations cannot create, edit, apply, or discard a proposal",
        );
        return None;
    };
    Some(grown)
}

/// The review items folding left: a subset of a bounded list, so it is bounded too.
fn bounded_items(
    items: Vec<ReviewItem>,
) -> BoundedVec<ReviewItem, cairn_schema::collections::ByDocumentSize> {
    match BoundedVec::new(items) {
        Ok(items) => items,
        Err(error) => unreachable!("folding keeps a subset of the items: {error}"),
    }
}

/// I6: `draft` with each later change to something it adds folded into that addition.
fn folded(session: &Session<'_>, draft: &ProposalDraft) -> ProposalDraft {
    let taken = crate::proposal::Taken::of(&session.candidate, &session.domain());
    let (mutations, items) =
        crate::proposal::fold(draft.mutations.as_slice(), draft.items.as_slice(), &taken);
    let Ok(mutations) = BoundedVec::new(mutations) else {
        unreachable!("folding never lengthens a bounded list")
    };
    ProposalDraft {
        mutations,
        items: bounded_items(items),
        ..draft.clone()
    }
}

/// Whether `proposal`'s content is past the size a proposal may hold, rejecting the write when
/// it is. PRACTICES, Explicit limits: like a graph, a proposal's content is at most 16 MiB.
fn oversize(session: &mut Session<'_>, proposal: &Proposal) -> bool {
    let bytes = match cairn_schema::to_json(&proposal.draft) {
        Ok(json) => json.len(),
        Err(error) => panic!("a proposal draft always serializes: {error}"),
    };
    if Limit::GraphBytes.check(bytes).is_ok() {
        return false;
    }
    reject(
        session,
        ViolationCode::LimitExceeded,
        &format!("the proposal would serialize to {bytes} bytes, past graph_bytes_max"),
    );
    if let Some(violation) = session.violations.last_mut() {
        violation.limit = Some(Limit::GraphBytes);
    }
    true
}

fn reject(session: &mut Session<'_>, code: ViolationCode, message: &str) {
    session.reject(code, None, message);
    if let (Some(found), PatchTarget::Proposal { id, .. }) =
        (session.violations.last_mut(), &session.patch.target)
    {
        found.at.subject = Some(Subject::Proposal(id.clone()));
    }
}

/// I6, H5: applying a proposal checks the revision its reviewer saw and the destination
/// revision it was drafted against, runs its mutations in order (each applied to the
/// candidate and appended to `delta`), and marks it applied, all in this one event.
pub(super) fn apply_to_destination(
    session: &mut Session<'_>,
    mutation: &Mutation,
    delta: &mut Vec<Write>,
) -> Vec<Write> {
    let Mutation::ApplyProposal {
        proposal: id,
        reviewed_revision,
    } = mutation
    else {
        unreachable!("dispatched for proposal application only")
    };
    let Some(found) = session.candidate.proposals.get(id).cloned() else {
        session.reject(
            ViolationCode::TargetMissing,
            None,
            format!("no proposal {id}"),
        );
        return Vec::new();
    };
    let destination = session.domain();
    let problem = if found.destination != destination {
        Some((
            ViolationCode::MutationNotForTarget,
            "the proposal belongs to another destination",
        ))
    } else if found.status != ProposalStatus::Open {
        Some((
            ViolationCode::ProposalNotOpen,
            "the proposal was applied or discarded",
        ))
    } else {
        None
    };
    if let Some((code, message)) = problem {
        reject_about(session, code, id, message);
        return Vec::new();
    }
    stale_unless(
        session,
        RevisionOf::Proposal(id.clone()),
        *reviewed_revision,
        found.revision,
    );
    let base = session.patch.base_revision;
    stale_unless(
        session,
        RevisionOf::Domain(destination.clone()),
        found.draft.destination_revision,
        base,
    );
    assert_eq!(found.status, ProposalStatus::Open);
    let closed = session
        .journey()
        .is_some_and(|journey| !journey.header.status.accepts_changes());
    if closed && found.draft.mutations.is_empty() {
        // Each of a proposal's mutations is held to the archived ban; an empty one would
        // otherwise write to an archived journey (B11).
        reject_about(
            session,
            ViolationCode::ArchivedJourney,
            id,
            ARCHIVED_REFUSAL,
        );
        return Vec::new();
    }
    let existed = exists(session, &destination);
    if !run_mutations(session, &found, existed, delta) {
        // The patch is rejected; the proposal stays open.
        return Vec::new();
    }
    let applied = Proposal {
        revision: found.revision.next(),
        status: ProposalStatus::Applied,
        closed: Some(closing(session.inputs)),
        ..found
    };
    vec![Write::Put(Record::Proposal(applied))]
}

/// C14, I6: an item that still needs a choice, or whose choice it does not offer, blocks
/// apply; each is listed, about its node where it has one.
fn unresolved_items(
    session: &mut Session<'_>,
    found: &Proposal,
    unresolved: &[cairn_schema::UnresolvedItem],
) {
    assert!(
        !unresolved.is_empty(),
        "only a blocked proposal is reported"
    );
    for blocked in unresolved {
        let item = usize::try_from(blocked.item)
            .ok()
            .and_then(|index| found.draft.items.as_slice().get(index));
        let node = item.and_then(crate::proposal::item_node);
        let message = format!(
            "review item {} is unresolved ({})",
            blocked.item,
            cairn_schema::wire_name(&blocked.reason)
        );
        match node {
            Some(node) => session.reject(ViolationCode::UnresolvedReviewItem, Some(node), message),
            None => reject_about(
                session,
                ViolationCode::UnresolvedReviewItem,
                &found.id,
                &message,
            ),
        }
    }
}

/// Runs a proposal's resolved mutations in order (its drafted mutations with its items'
/// choices applied), each applied to the candidate and appended to
/// `delta`; true when every one applied and the destination exists afterwards.
fn run_mutations(
    session: &mut Session<'_>,
    found: &Proposal,
    existed: bool,
    delta: &mut Vec<Write>,
) -> bool {
    let found_before = session.violations.len();
    let mutations = match crate::proposal::resolve(
        &found.draft,
        match &session.patch.target {
            cairn_schema::PatchTarget::Route(route) => session.candidate.latest_graph(route),
            _ => None,
        },
    ) {
        Ok(mutations) => mutations,
        Err(unresolved) => {
            unresolved_items(session, found, &unresolved);
            return false;
        }
    };
    if cairn_schema::Limit::MutationCountPerPatch
        .check(mutations.len())
        .is_err()
    {
        reject_about(
            session,
            ViolationCode::LimitExceeded,
            &found.id,
            "the resolved proposal holds more mutations than one patch may",
        );
        if let Some(violation) = session.violations.last_mut() {
            violation.limit = Some(cairn_schema::Limit::MutationCountPerPatch);
        }
        return false;
    }
    session.proposing_agent.clone_from(&found.proposing_agent);
    for (position, inner) in mutations.iter().enumerate() {
        session.inner = Some(u32::try_from(position).unwrap_or(u32::MAX));
        super::apply(session, inner, delta);
    }
    session.inner = None;
    session.proposing_agent = None;
    // A proposal for a new destination must create it; one for an existing destination may
    // delete it (A19).
    let created = existed || exists(session, &session.domain());
    if !created && session.violations.len() == found_before {
        session.reject(
            ViolationCode::TargetMissing,
            None,
            "the proposal does not create its destination",
        );
    }
    assert!(created || session.violations.len() > found_before);
    session.violations.len() == found_before
}

fn exists(session: &Session<'_>, domain: &cairn_schema::Domain) -> bool {
    match domain {
        cairn_schema::Domain::Journey(id) => session.candidate.journeys.contains_key(id),
        cairn_schema::Domain::Route(id) => session.candidate.routes.contains_key(id),
        cairn_schema::Domain::Deployment => true,
    }
}

fn reject_about(
    session: &mut Session<'_>,
    code: ViolationCode,
    id: &cairn_schema::ProposalId,
    message: &str,
) {
    session.reject(code, None, message);
    if let Some(found) = session.violations.last_mut() {
        found.at.subject = Some(Subject::Proposal(id.clone()));
    }
}

/// H5: a revision the reviewer or drafter saw that has moved on makes the patch stale.
fn stale_unless(
    session: &mut Session<'_>,
    of: RevisionOf,
    expected: cairn_schema::Revision,
    current: cairn_schema::Revision,
) {
    if expected != current {
        session.conflicts.push(RevisionConflict {
            of,
            expected,
            current,
        });
    }
}
