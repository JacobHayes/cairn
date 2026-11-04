//! The deployment's mutations: identities (E6, H3), created in any patch and edited, merged
//! and deleted in the deployment's, and the hard deletion of journeys and routes (A19).

use std::collections::{BTreeMap, BTreeSet};

use cairn_schema::{
    DeletedId, Domain, GraphId, Identity, IdentityKey, IdentitySet, JourneyId, Limit, Mutation,
    Record, RecordKey, Revision, RevisionConflict, RevisionOf, Subject, Violation, ViolationCode,
    Write, limits::CHAIN_COUNT_PER_REJECTION_MAX,
};

use super::{KeptRemoval, Session};
use crate::identity;
use crate::validate::violation;

/// Applies an identity mutation.
pub(super) fn apply(session: &mut Session<'_>, mutation: &Mutation) -> Vec<Write> {
    match mutation {
        Mutation::CreateIdentity { identity } => create(session, identity),
        Mutation::EditIdentity { identity } => edit(session, identity),
        Mutation::MergeIdentities {
            survivor,
            merged,
            journeys,
        } => merge(session, survivor, merged, journeys),
        Mutation::DeleteIdentity { identity } => delete(session, identity),
        Mutation::DeleteJourney { journey, revision } => {
            hard_delete(session, &DeletedId::Journey(journey.clone()), *revision)
        }
        Mutation::DeleteRoute { route, revision } => {
            hard_delete(session, &DeletedId::Route(route.clone()), *revision)
        }
        other => unreachable!("{other:?} is dispatched elsewhere"),
    }
}

fn reject_identity(
    session: &mut Session<'_>,
    code: ViolationCode,
    key: &IdentityKey,
    message: &str,
) {
    session.reject(code, None, message);
    if let Some(found) = session.violations.last_mut() {
        found.at.subject = Some(Subject::Identity(key.clone()));
    }
}

/// E6: a create needs no deployment revision, so a journey patch can create a person and
/// answer with them at once; a key already an identity or an alias is rejected, and so is an
/// identity past `identity_count_per_deployment_max`.
fn create(session: &mut Session<'_>, identity: &Identity) -> Vec<Write> {
    let deployment = &session.candidate.deployment;
    if deployment.identities.get(&identity.key).is_some()
        || deployment.aliases.contains_key(&identity.key)
    {
        reject_identity(
            session,
            ViolationCode::IdentityKeyTaken,
            &identity.key,
            "the key is already an identity or an alias",
        );
        return Vec::new();
    }
    if Limit::IdentityCountPerDeployment
        .check(deployment.identities.len() + 1)
        .is_err()
    {
        reject_identity(
            session,
            ViolationCode::LimitExceeded,
            &identity.key,
            "past identity_count_per_deployment_max",
        );
        if let Some(found) = session.violations.last_mut() {
            found.limit = Some(Limit::IdentityCountPerDeployment);
        }
        return Vec::new();
    }
    session.created_identities.insert(identity.key.clone());
    assert!(session.created_identities.contains(&identity.key));
    if identity.journey.is_some() {
        session.kept_identities.insert(identity.key.clone());
    }
    vec![Write::Put(Record::Identity(identity.clone()))]
}

// PRD: E8.
/// An edit replaces the identity. Sharing one (no journey) is always allowed. Keeping one to a
/// journey, from shared or from another journey, is recorded for the identity stage, which
/// checks it on the result of the patch (`scope_refusals`), as it checks that the journey
/// exists.
fn edit(session: &mut Session<'_>, identity: &Identity) -> Vec<Write> {
    let Some(existing) = session.candidate.deployment.identities.get(&identity.key) else {
        reject_identity(
            session,
            ViolationCode::IdentityUnresolved,
            &identity.key,
            "no such identity to edit",
        );
        return Vec::new();
    };
    if identity.journey.is_some() {
        if existing.journey != identity.journey {
            session.scope_edits.insert(identity.key.clone());
        }
        session.kept_identities.insert(identity.key.clone());
    }
    vec![Write::Put(Record::Identity(identity.clone()))]
}

// PRD: E8.
/// The refusals of the identities the patch kept to a journey, on its result: each is still
/// kept to the journey it was edited to, and no journey or route other than that one names the
/// person or one of their aliases, among the graphs loaded for the patch. The refusal lists
/// them by name, up to the rejection limit, and says the person stays shared.
pub(crate) fn scope_refusals(session: &Session<'_>) -> Vec<Violation> {
    let deployment = &session.candidate.deployment;
    let mut refusals = Vec::new();
    // A merge's survivor may since have been merged into another: what it absorbed counts
    // for the person it became.
    let survivors: BTreeSet<&IdentityKey> = session.scope_edits.iter().collect();
    for merge in &session.scope_merges {
        let survivor = deployment
            .aliases
            .get(&merge.survivor)
            .unwrap_or(&merge.survivor);
        let Some(journey) = deployment
            .identities
            .get(survivor)
            .and_then(|found| found.journey.as_ref())
        else {
            continue;
        };
        for (key, kept_to) in &merge.absorbed {
            if kept_to.as_ref() == Some(journey) {
                continue;
            }
            let mut refusal = violation(
                ViolationCode::IdentityNotShared,
                "a person kept to a journey absorbs only people kept to the same journey; merge into a shared person instead".to_owned(),
            );
            refusal.at.subject = Some(Subject::Identity(key.clone()));
            refusals.push(refusal);
        }
    }
    for key in survivors {
        let Some(identity) = deployment.identities.get(key) else {
            continue;
        };
        let Some(journey) = &identity.journey else {
            continue;
        };
        let aliases = aliases_of(deployment, key);
        let named: BTreeSet<&IdentityKey> = std::iter::once(key).chain(&aliases).collect();
        let referring = referring_graphs(session, &named, Some(journey));
        if referring.is_empty() {
            continue;
        }
        let (listed, more) = listing(session, key, referring);
        let mut refusal = violation(
            ViolationCode::IdentityNotShared,
            format!(
                "{} is also named by {}{more}, so they must stay shared",
                identity.display(),
                named_list(session, &listed),
            ),
        );
        refusal.at.subject = Some(Subject::Identity(key.clone()));
        refusal.related.extend(listed);
        refusals.push(refusal);
    }
    refusals
}

/// The aliases that resolve to `identity`.
fn aliases_of(deployment: &cairn_schema::Deployment, identity: &IdentityKey) -> Vec<IdentityKey> {
    deployment
        .aliases
        .iter()
        .filter(|(_, target)| *target == identity)
        .map(|(alias, _)| alias.clone())
        .collect()
}

/// The first `chain_count_per_rejection_max` of `referring` for a rejection to list, and the
/// words saying how many more there are (those beyond the loaded graphs are counted by the
/// host).
fn listing(
    session: &Session<'_>,
    identity: &IdentityKey,
    mut referring: Vec<Subject>,
) -> (Vec<Subject>, String) {
    let listed = referring.len().min(CHAIN_COUNT_PER_REJECTION_MAX as usize);
    let unlisted = u32::try_from(referring.len() - listed).unwrap_or(u32::MAX)
        + session
            .candidate
            .unlisted_references
            .get(&Subject::Identity(identity.clone()))
            .copied()
            .unwrap_or_default();
    referring.truncate(listed);
    let more = if unlisted == 0 {
        String::new()
    } else {
        format!(", and {unlisted} more not listed")
    };
    (referring, more)
}

/// The names of the journeys and routes in `subjects`, quoted and joined.
fn named_list(session: &Session<'_>, subjects: &[Subject]) -> String {
    let candidate = &session.candidate;
    let names: Vec<String> = subjects
        .iter()
        .filter_map(|subject| match subject {
            Subject::Journey(id) => candidate.journeys.get(id).map(|j| j.header.name.as_str()),
            Subject::Route(id) => candidate.routes.get(id).map(|r| r.header.name.as_str()),
            _ => None,
        })
        .map(|name| format!("\"{name}\""))
        .collect();
    names.join(", ")
}

/// E6, H3: each merged identity's key becomes an alias of the survivor, which takes its emails;
/// aliases of a merged identity follow it, so every alias stays one step from an identity. The
/// journeys referencing the survivor or any merged identity must be exactly those the merge
/// names, at their revisions, and each is validated against the merged deployment: one group
/// is one snapshot, so a merge of several is not a chain of pairs.
fn merge(
    session: &mut Session<'_>,
    survivor: &IdentityKey,
    merged: &IdentitySet,
    journeys: &BTreeMap<JourneyId, Revision>,
) -> Vec<Write> {
    if merge_refused(session, survivor, merged) {
        return Vec::new();
    }
    let deployment = &session.candidate.deployment;
    let absorbed = merged
        .iter()
        .map(|key| {
            let journey = deployment
                .identities
                .get(key)
                .and_then(|found| found.journey.clone());
            (key.clone(), journey)
        })
        .collect();
    session.scope_merges.push(super::ScopeMerge {
        survivor: survivor.clone(),
        absorbed,
    });
    session.scope_edits.insert(survivor.clone());
    let deployment = &session.candidate.deployment;
    let Some(kept) = deployment.identities.get(survivor) else {
        unreachable!("the survivor was found above")
    };
    let mut joined = kept.clone();
    for key in merged.iter() {
        let Some(gone) = deployment.identities.get(key) else {
            unreachable!("every merged identity was found above")
        };
        joined.emails.extend(gone.emails.iter().cloned());
    }
    // Every record an event carries reads back, so a merge that would put an identity past its
    // email limit, or name more journeys than a merge may, is refused here rather than only
    // by the final check, which a later edit in the patch could pass (PRACTICES, Explicit
    // limits).
    let counts = [
        (Limit::EmailCountPerIdentity, joined.emails.len()),
        (Limit::JourneyCountPerMerge, journeys.len()),
    ];
    if let Some(exceeded) = counts
        .into_iter()
        .find_map(|(limit, count)| limit.check(count).err())
    {
        let message = format!("{} past {}", exceeded.count, exceeded.limit.name());
        reject_identity(session, ViolationCode::LimitExceeded, survivor, &message);
        if let Some(found) = session.violations.last_mut() {
            found.limit = Some(exceeded.limit);
        }
        return Vec::new();
    }
    let mut writes: Vec<Write> = merged
        .iter()
        .map(|key| Write::Remove(RecordKey::Identity(key.clone())))
        .collect();
    writes.push(Write::Put(Record::Identity(joined)));
    writes.extend(merged.iter().map(|key| {
        Write::Put(Record::IdentityAlias {
            alias: key.clone(),
            identity: survivor.clone(),
        })
    }));
    for (alias, target) in &deployment.aliases {
        if merged.as_set().contains(target) {
            writes.push(Write::Put(Record::IdentityAlias {
                alias: alias.clone(),
                identity: survivor.clone(),
            }));
        }
    }
    let affected: BTreeSet<&IdentityKey> = std::iter::once(survivor).chain(merged.iter()).collect();
    check_journeys(session, &affected, journeys);
    writes
}

// PRD: E8.
/// E6: whether a merge's identities are unfit to merge, with the violations that say why: none
/// to merge, the survivor among them, or one that does not exist. Whether a kept survivor
/// absorbs only people kept to its journey is checked on the result (`scope_refusals`).
fn merge_refused(session: &mut Session<'_>, survivor: &IdentityKey, merged: &IdentitySet) -> bool {
    let deployment = &session.candidate.deployment;
    if merged.is_empty() {
        reject_identity(
            session,
            ViolationCode::IdentityUnresolved,
            survivor,
            "a merge names at least one identity to merge into the survivor",
        );
        return true;
    }
    if merged.as_set().contains(survivor) {
        reject_identity(
            session,
            ViolationCode::AliasCycle,
            survivor,
            "an identity cannot merge into itself",
        );
        return true;
    }
    let missing: Vec<IdentityKey> = std::iter::once(survivor)
        .chain(merged.iter())
        .filter(|key| deployment.identities.get(key).is_none())
        .cloned()
        .collect();
    if !missing.is_empty() {
        for key in &missing {
            reject_identity(
                session,
                ViolationCode::IdentityUnresolved,
                key,
                "a merge joins existing identities",
            );
        }
        return true;
    }
    false
}

/// E6: an identity nothing refers to goes with its emails and every alias resolving to it. A
/// journey, route draft, or route version naming it or one of its aliases keeps it: the
/// graphs loaded for the patch (any one is enough to refuse) are listed, and the commit
/// rechecks that none refers to it.
fn delete(session: &mut Session<'_>, identity: &IdentityKey) -> Vec<Write> {
    let deployment = &session.candidate.deployment;
    if deployment.identities.get(identity).is_none() {
        reject_identity(
            session,
            ViolationCode::IdentityUnresolved,
            identity,
            "no such identity to delete",
        );
        return Vec::new();
    }
    let aliases = aliases_of(deployment, identity);
    let named: BTreeSet<&IdentityKey> = std::iter::once(identity).chain(&aliases).collect();
    let referring = referring_graphs(session, &named, None);
    if !referring.is_empty() {
        // The rejection lists what refers to the identity, up to the limit, and says how many
        // more there are.
        let (listed, more) = listing(session, identity, referring);
        reject_identity(
            session,
            ViolationCode::IdentityInUse,
            identity,
            &format!(
                "journeys or routes still refer to the identity{more}; merge it into another instead"
            ),
        );
        if let Some(found) = session.violations.last_mut() {
            found.related.extend(listed);
        }
        return Vec::new();
    }
    let mut writes: Vec<Write> = aliases
        .into_iter()
        .map(|alias| Write::Remove(RecordKey::IdentityAlias(alias)))
        .collect();
    writes.push(Write::Remove(RecordKey::Identity(identity.clone())));
    writes
}

/// The journeys, and the routes with a draft or version, among the records loaded that name
/// any of `identities`, leaving out journey `except` when given.
fn referring_graphs(
    session: &Session<'_>,
    identities: &BTreeSet<&IdentityKey>,
    except: Option<&JourneyId>,
) -> Vec<Subject> {
    let candidate = &session.candidate;
    let deployment = &candidate.deployment;
    let mut found = Vec::new();
    let graphs = candidate
        .journeys
        .keys()
        .map(|id| GraphId::Journey(id.clone()))
        .chain(
            candidate
                .routes
                .iter()
                .filter(|(_, route)| route.draft.is_some())
                .map(|(id, _)| GraphId::RouteDraft(id.clone())),
        )
        .chain(
            candidate
                .versions
                .keys()
                .map(|lineage| GraphId::RouteVersion {
                    route: lineage.route.clone(),
                    version: lineage.version,
                }),
        );
    for id in graphs {
        if matches!(&id, GraphId::Journey(journey) if Some(journey) == except) {
            continue;
        }
        let references = match &id {
            GraphId::Journey(journey) => candidate
                .journeys
                .get(journey)
                .map(cairn_schema::Journey::identity_references),
            GraphId::RouteDraft(_) | GraphId::RouteVersion { .. } => candidate
                .graph(&id)
                .map(cairn_schema::Graph::identity_references),
        };
        let Some(references) = references else {
            continue;
        };
        if !identity::refers_to(&references, deployment, identities) {
            continue;
        }
        let subject = match id {
            GraphId::Journey(journey) => Subject::Journey(journey),
            GraphId::RouteDraft(route) | GraphId::RouteVersion { route, .. } => {
                Subject::Route(route)
            }
        };
        if !found.contains(&subject) {
            found.push(subject);
        }
    }
    found
}

/// The journeys loaded for a merge that reference any of the identities must be the ones it
/// names, at the revisions it names (E6, H5); each is then validated with every merge of the
/// patch applied.
fn check_journeys(
    session: &mut Session<'_>,
    identities: &BTreeSet<&IdentityKey>,
    named: &BTreeMap<JourneyId, Revision>,
) {
    let deployment = &session.candidate.deployment;
    let mut referencing = Vec::new();
    for (id, journey) in &session.candidate.journeys {
        if identity::refers_to(&journey.identity_references(), deployment, identities) {
            referencing.push((id.clone(), journey.revision));
        }
    }
    for (id, current) in &referencing {
        let expected = named.get(id).copied().unwrap_or(Revision::NONE);
        if expected != *current {
            session.conflicts.push(RevisionConflict {
                of: RevisionOf::Domain(Domain::Journey(id.clone())),
                expected,
                current: *current,
            });
        }
    }
    for (id, expected) in named {
        if !referencing.iter().any(|(found, _)| found == id) {
            let current = session
                .candidate
                .journeys
                .get(id)
                .map_or(Revision::NONE, |journey| journey.revision);
            session.conflicts.push(RevisionConflict {
                of: RevisionOf::Domain(Domain::Journey(id.clone())),
                expected: *expected,
                current,
            });
        }
    }
    // A later merge in the patch adds its journeys; it never drops an earlier merge's (E6).
    session
        .merge_checked
        .extend(referencing.into_iter().map(|(id, _)| id));
}

// PRD: A19, E8.
/// A hard delete of a journey or a route: the domain goes whole, its id is recorded so it is
/// never used again, and the deployment log keeps the event. The domain must be at the
/// revision the deletion names, as the host loaded it; one that moved or is gone makes the
/// patch stale, every such one listed, and the commit checks the revisions again. A route still
/// in use is refused once the whole patch has applied (stages), so a patch can delete a route
/// with the journeys on it in any order. Deleting a journey removes the identities kept to it,
/// and the aliases of those, in the same patch (E8).
fn hard_delete(session: &mut Session<'_>, id: &DeletedId, named: Revision) -> Vec<Write> {
    let domain = id.domain();
    if !session.deleted.insert(id.clone()) {
        session.reject(
            ViolationCode::TargetMissing,
            None,
            format!("{domain} is deleted earlier in this patch"),
        );
        if let Some(found) = session.violations.last_mut() {
            found.at.subject = Some(deleted_subject(id));
        }
        return Vec::new();
    }
    let current = session.candidate.revision(&domain);
    if current == Revision::NONE && named == Revision::NONE {
        session.reject(
            ViolationCode::TargetMissing,
            None,
            format!("{domain} does not exist"),
        );
        if let Some(found) = session.violations.last_mut() {
            found.at.subject = Some(deleted_subject(id));
        }
        return Vec::new();
    }
    if current != named {
        session.conflicts.push(RevisionConflict {
            of: RevisionOf::Domain(domain),
            expected: named,
            current,
        });
        return Vec::new();
    }
    let mut writes = vec![
        Write::Remove(RecordKey::Domain(domain)),
        Write::Put(Record::Deleted {
            id: id.clone(),
            deleted_at: session.inputs.at,
        }),
    ];
    if let DeletedId::Journey(journey) = id {
        let removed = kept_removals(&session.candidate.deployment, journey);
        let aliases = removed.iter().flat_map(|removal| {
            removal
                .keys
                .iter()
                .filter(|key| **key != removal.identity)
                .map(|alias| Write::Remove(RecordKey::IdentityAlias(alias.clone())))
        });
        let identities = removed
            .iter()
            .map(|removal| Write::Remove(RecordKey::Identity(removal.identity.clone())));
        writes.extend(aliases.chain(identities).collect::<Vec<_>>());
        session.kept_removals.extend(removed);
    }
    writes
}

/// E8: each person kept to `journey`, with their aliases: what the journey's deletion removes,
/// and what [`removal_refusals`] checks afterwards.
fn kept_removals(deployment: &cairn_schema::Deployment, journey: &JourneyId) -> Vec<KeptRemoval> {
    deployment
        .identities
        .values()
        .filter(|identity| identity.journey.as_ref() == Some(journey))
        .map(|identity| KeptRemoval {
            identity: identity.key.clone(),
            keys: std::iter::once(identity.key.clone())
                .chain(aliases_of(deployment, &identity.key))
                .collect(),
        })
        .collect()
}

// PRD: E8.
/// The refusals of the people removed with a deleted journey, on the result of the patch: a
/// journey or route the patch leaves, among the graphs loaded, still names one of them or one
/// of their aliases, and would be left naming nobody. A patch that deletes that journey too
/// passes whatever the order.
pub(crate) fn removal_refusals(session: &Session<'_>) -> Vec<Violation> {
    let mut refusals = Vec::new();
    for removed in &session.kept_removals {
        let named: BTreeSet<&IdentityKey> = removed.keys.iter().collect();
        let referring = referring_graphs(session, &named, None);
        if referring.is_empty() {
            continue;
        }
        let (listed, more) = listing(session, &removed.identity, referring);
        let mut refusal = violation(
            ViolationCode::IdentityInUse,
            format!("journeys or routes other than the one deleted still name this person{more}"),
        );
        refusal.at.subject = Some(Subject::Identity(removed.identity.clone()));
        refusal.related.extend(listed);
        refusals.push(refusal);
    }
    refusals
}

/// The subject a deletion's violation is about.
pub(crate) fn deleted_subject(id: &DeletedId) -> Subject {
    match id {
        DeletedId::Journey(journey) => Subject::Journey(journey.clone()),
        DeletedId::Route(route) => Subject::Route(route.clone()),
    }
}
