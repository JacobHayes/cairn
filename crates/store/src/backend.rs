//! The commit rules every backend applies the same way, over schema values, so the memory
//! and SQLite backends cannot drift: the change set's shape, which receipts a stale
//! revision's intervening events come from, and the checks only a commit can make on the
//! records it produced. The read side (what a graph refers to, which nodes an event is
//! about, search text, index listing, insertion uses) is in [`query`].

use std::collections::{BTreeMap, BTreeSet};

use cairn_schema::{
    ChangeSet, DeletedId, Deployment, Domain, EventType, Graph, GraphId, GraphKey, GraphRecord,
    IdentityKey, JourneyHeader, JourneyState, Limit, Location, NodeField, NodeKey, PatchReceipt,
    PatchTarget, ProposalId, Record, RecordKey, Rejection, RetiredKey, RetiredKeys, Revision,
    RevisionConflict, RevisionOf, RouteId, Slug, Subject, TouchedSet, Violation, ViolationCode,
    Violations, Write, limits::GRAPH_BYTES_MAX,
};

use crate::commit::{Commit, CommitError, Committed, Precondition, StoreError};

pub mod query;

/// What a commit's change set says about itself, checked before anything is read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Shape {
    /// The domain the patch belongs to.
    pub domain: Domain,
    /// Whose revision the commit advances: the domain's, or a proposal's (H5).
    pub advances: RevisionOf,
    /// The revision it produces.
    pub revision: Revision,
    /// The identity keys the change set creates (E6), wherever they ride.
    pub created_identities: BTreeSet<IdentityKey>,
    /// A patch outside the deployment that writes identities: the deployment revision moves
    /// too (E6).
    pub bumps_deployment: bool,
    /// The journeys and routes a deployment patch hard-deletes (A19).
    pub deletes: BTreeSet<DeletedId>,
    /// The routes the change set's records use: a journey's lineage. Each must not have been
    /// hard-deleted meanwhile (A19).
    pub used_routes: BTreeSet<RouteId>,
    /// Every graph the change set writes into.
    pub graphs: BTreeSet<GraphId>,
    /// Whether the change set writes the deployment's identities or aliases.
    pub writes_deployment: bool,
    /// The graphs whose nodes the change set writes, so the rows of the identities their
    /// conditions compare are rebuilt (E6).
    pub conditions_changed: BTreeSet<GraphId>,
}

impl Shape {
    /// The rules a change set must follow whatever the stored state: its receipt names the
    /// target's domain and the revision after the base; its events are the patch's, in
    /// order; and every write stays in the domain, except identity creates riding in another
    /// domain's patch (E6) and, in a deployment patch, the journeys and routes it deletes whole
    /// (A19).
    ///
    /// # Errors
    ///
    /// [`StoreError::Malformed`] naming the first rule broken.
    pub fn of(commit: &Commit) -> Result<Shape, StoreError> {
        let change_set = &commit.change_set;
        let domain = commit.target.domain();
        let receipt = &change_set.receipt;
        if receipt.domain != domain {
            return malformed(format!(
                "the receipt names {}, the patch targets {domain}",
                receipt.domain
            ));
        }
        if receipt.revision != commit.base_revision.next() {
            return malformed(format!(
                "the receipt's revision {} does not follow the base revision {}",
                receipt.revision, commit.base_revision
            ));
        }
        check_events(change_set, &domain)?;
        let advances = match &commit.target {
            PatchTarget::Proposal { id, .. } => RevisionOf::Proposal(id.clone()),
            _ => RevisionOf::Domain(domain.clone()),
        };
        let mut shape = Shape {
            domain,
            advances,
            revision: receipt.revision,
            created_identities: BTreeSet::new(),
            bumps_deployment: false,
            deletes: BTreeSet::new(),
            used_routes: BTreeSet::new(),
            graphs: BTreeSet::new(),
            writes_deployment: false,
            conditions_changed: BTreeSet::new(),
        };
        for event in &change_set.events {
            for write in &event.delta {
                shape.classify(write, event.event_type)?;
            }
        }
        Ok(shape)
    }

    /// Whether an identity an event of `event_type` puts is a new one: an identity create, or a
    /// proposal applied to a journey or route, whose mutations may create identities (they ride
    /// in any patch) but never edit one (deployment only).
    fn creates_identity(&self, event_type: EventType) -> bool {
        event_type == EventType::IdentityCreated
            || (event_type == EventType::ProposalApplied && self.domain != Domain::Deployment)
    }

    fn classify(&mut self, write: &Write, event_type: EventType) -> Result<(), StoreError> {
        let key = match write {
            Write::Put(record) => {
                if let Record::Identity(identity) = record
                    && self.creates_identity(event_type)
                {
                    self.created_identities.insert(identity.key.clone());
                }
                if let Record::JourneyHeader(JourneyHeader {
                    lineage: Some(lineage),
                    ..
                }) = record
                {
                    self.used_routes.insert(lineage.route.clone());
                }
                record.key()
            }
            Write::Remove(key) => {
                if let RecordKey::Domain(domain) = key
                    && self.domain == Domain::Deployment
                    && let Some(id) = DeletedId::of(domain)
                {
                    self.deletes.insert(id);
                    return Ok(());
                }
                key.clone()
            }
            Write::CopyGraph { to, .. } => RecordKey::Graph(to.clone()),
        };
        if let RecordKey::Graph(graph) | RecordKey::InGraph { graph, .. } = &key {
            self.graphs.insert(graph.clone());
        }
        if let RecordKey::Graph(graph)
        | RecordKey::InGraph {
            graph,
            key:
                GraphKey::Node(_)
                | GraphKey::NodeField {
                    field: NodeField::RelevantWhen,
                    ..
                },
        } = &key
        {
            self.conditions_changed.insert(graph.clone());
        }
        if matches!(key, RecordKey::Identity(_) | RecordKey::IdentityAlias(_)) {
            self.writes_deployment = true;
        }
        if key.domain() == self.domain {
            return Ok(());
        }
        let riding_create =
            matches!(write, Write::Put(Record::Identity(_))) && self.creates_identity(event_type);
        if riding_create {
            self.bumps_deployment = true;
            return Ok(());
        }
        malformed(format!(
            "a patch to {} writes {key:?}, outside its domain",
            self.domain
        ))
    }
}

/// The events are the receipt's patch's, numbered from 0 in order, each in the patch's log.
fn check_events(change_set: &ChangeSet, domain: &Domain) -> Result<(), StoreError> {
    let receipt = &change_set.receipt;
    if change_set.events.is_empty() {
        return malformed("a change set has at least one event".to_owned());
    }
    for (position, event) in change_set.events.iter().enumerate() {
        if event.patch_id != receipt.patch_id {
            return malformed(format!(
                "event {position} belongs to patch {}, not {}",
                event.patch_id, receipt.patch_id
            ));
        }
        if usize::try_from(event.ordinal).ok() != Some(position) {
            return malformed(format!("event {position} has ordinal {}", event.ordinal));
        }
        if event.log != *domain {
            return malformed(format!("event {position} is logged to {}", event.log));
        }
    }
    Ok(())
}

fn malformed<T>(reason: String) -> Result<T, StoreError> {
    Err(StoreError::Malformed(reason))
}

/// A receipt as a backend keeps it: what the commit advanced, so a stale patch's
/// intervening events can be found by the revisions they produced.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredReceipt {
    /// The receipt answered on resubmission.
    pub receipt: PatchReceipt,
    /// The proposal the patch targeted, when it did: its revision is the receipt's.
    pub proposal: Option<ProposalId>,
    /// The deployment revision the commit produced, when it moved it: a deployment patch,
    /// or an identity create riding in another domain's patch (E6).
    pub deployment_revision: Option<Revision>,
    /// The revisions the commit left the proposals it wrote at, when it targeted a domain
    /// (applying a proposal writes it from its destination's patch, I6); 0 for a proposal it
    /// removed, directly or by hard-deleting its journey (A19). The backend adds the
    /// proposals a hard delete takes, which the change set does not name.
    pub proposals: BTreeMap<ProposalId, Revision>,
    /// What the commit wrote in the deployment, kept with the receipt: a riding identity
    /// create's event is in its journey's log, which a hard delete removes (A19), and a
    /// stale deployment patch must still be told what moved (H5).
    pub deployment_touched: TouchedSet,
}

impl StoredReceipt {
    /// The receipt a commit of `shape` stores.
    #[must_use]
    pub fn new(change_set: &ChangeSet, shape: &Shape, deployment: Revision) -> Self {
        let proposal = match &shape.advances {
            RevisionOf::Proposal(id) => Some(id.clone()),
            RevisionOf::Domain(_) => None,
        };
        let mut proposals = BTreeMap::new();
        for write in change_set.writes() {
            match write {
                Write::Put(Record::Proposal(written)) if proposal.as_ref() != Some(&written.id) => {
                    proposals.insert(written.id.clone(), written.revision);
                }
                Write::Remove(RecordKey::Proposal { id, .. }) if proposal.as_ref() != Some(id) => {
                    proposals.insert(id.clone(), Revision::NONE);
                }
                _ => {}
            }
        }
        let mut deployment_touched = TouchedSet::default();
        for key in change_set.touched().as_set() {
            if key.domain() == Domain::Deployment {
                deployment_touched.insert(key.clone());
            }
        }
        let moved = shape.domain == Domain::Deployment || shape.bumps_deployment;
        Self {
            receipt: change_set.receipt.clone(),
            proposal,
            deployment_revision: moved.then_some(deployment),
            proposals,
            deployment_touched,
        }
    }

    /// H5: whether this commit moved `of` past `expected`, so its events intervened.
    #[must_use]
    pub fn moved_past(&self, of: &RevisionOf, expected: Revision) -> bool {
        match of {
            RevisionOf::Domain(Domain::Deployment) => self
                .deployment_revision
                .is_some_and(|moved| moved > expected),
            RevisionOf::Domain(domain) => {
                let targeted = self.proposal.is_none()
                    && self.receipt.domain == *domain
                    && self.receipt.revision > expected;
                // A hard delete moves the domain it removes, whatever it was at (A19).
                let deleted = DeletedId::of(domain).is_some_and(|id| {
                    self.deployment_touched
                        .as_set()
                        .contains(&RecordKey::Deleted(id))
                });
                targeted || deleted
            }
            RevisionOf::Proposal(id) => {
                let targeted =
                    self.proposal.as_ref() == Some(id) && self.receipt.revision > expected;
                // A proposal left at 0 was removed, which moves it whatever it was at.
                let written = self
                    .proposals
                    .get(id)
                    .is_some_and(|after| *after > expected || *after == Revision::NONE);
                targeted || written
            }
        }
    }
}

/// The revisions a commit is checked against: its target's base revision first, then each
/// precondition's.
#[must_use]
pub fn expected_revisions(commit: &Commit, shape: &Shape) -> Vec<(RevisionOf, Revision)> {
    let mut expected = vec![(shape.advances.clone(), commit.base_revision)];
    for precondition in &commit.preconditions {
        if let crate::commit::Precondition::Revision { of, expected: at } = precondition {
            expected.push((of.clone(), *at));
        }
    }
    expected
}

/// The rejection for revisions that moved (H5).
#[must_use]
pub fn stale(conflicts: Vec<RevisionConflict>, intervening: TouchedSet) -> CommitError {
    CommitError::Rejected(Rejection::Stale {
        conflicts,
        intervening,
    })
}

/// H5: a committed patch id resubmitted: the same content is answered from its receipt,
/// other content is rejected.
///
/// # Errors
///
/// [`Rejection::PatchIdReused`] for other content.
pub fn resubmission(
    stored: &PatchReceipt,
    submitted: &PatchReceipt,
) -> Result<Committed, CommitError> {
    if stored.content_hash == submitted.content_hash {
        Ok(Committed::AlreadyApplied(stored.clone()))
    } else {
        Err(CommitError::Rejected(Rejection::PatchIdReused {
            patch_id: submitted.patch_id.clone(),
        }))
    }
}

/// The rejection listing every violation found, each once (two checks can find one problem:
/// an identity created at an alias's key is both a taken key and an alias that is an
/// identity), or nothing when there are none.
///
/// # Errors
///
/// [`Rejection::Invalid`] with the violations.
pub fn reject_violations(mut violations: Vec<Violation>) -> Result<(), CommitError> {
    // A key taken is one problem however it was found; other violations of one code on one
    // subject are distinct problems (two emails another identity holds), told apart by message.
    let mut seen = BTreeSet::new();
    violations.retain(|violation| {
        let detail =
            (violation.code != ViolationCode::IdentityKeyTaken).then(|| violation.message.clone());
        seen.insert((violation.code, violation.at.subject.clone(), detail))
    });
    if violations.is_empty() {
        return Ok(());
    }
    Err(rejection(violations))
}

/// The rejection listing `violations`.
///
/// # Panics
///
/// When `violations` is empty: a rejection lists what it rejects.
fn rejection(violations: Vec<Violation>) -> CommitError {
    assert!(!violations.is_empty(), "a rejection lists what it rejects");
    match Violations::new(violations) {
        Ok(violations) => CommitError::Rejected(Rejection::Invalid { violations }),
        Err(error) => CommitError::Failed(StoreError::Backend(format!(
            "violations could not be listed: {error}"
        ))),
    }
}

/// A violation about `subject`.
fn violation(code: ViolationCode, subject: Subject, message: String) -> Violation {
    Violation {
        code,
        at: Location {
            subject: Some(subject),
            ..Location::default()
        },
        message,
        related: Vec::new(),
        limit: None,
        failures: BTreeSet::new(),
        chains: None,
        caused_by: std::collections::BTreeSet::new(),
    }
}

/// A19: a create at a hard-deleted journey's or route's id.
#[must_use]
pub fn deleted_id(id: &DeletedId) -> Violation {
    let subject = match id {
        DeletedId::Journey(journey) => Subject::Journey(journey.clone()),
        DeletedId::Route(route) => Subject::Route(route.clone()),
    };
    violation(
        ViolationCode::DeletedId,
        subject,
        format!("{id} was deleted, and a deleted id is never reused"),
    )
}

/// A19: a journey's lineage on a route hard-deleted since the patch was
/// checked: what it would use is gone, and its id is never reused.
#[must_use]
pub fn used_deleted(route: &RouteId) -> Violation {
    violation(
        ViolationCode::DeletedId,
        Subject::Route(route.clone()),
        format!("{route} was deleted, so nothing can follow it"),
    )
}

/// A19: the graphs among `graphs` (those using a route a commit deletes, or referring to an
/// identity it deletes or merges) that the commit does not delete with them: a journey or
/// route it deletes takes its own uses and references along.
#[must_use]
pub fn outside_deleted(graphs: BTreeSet<GraphId>, deletes: &BTreeSet<DeletedId>) -> Vec<GraphId> {
    graphs
        .into_iter()
        .filter(|graph| DeletedId::of(&graph.domain()).is_none_or(|id| !deletes.contains(&id)))
        .collect()
}

/// E6, E8: the identities a precondition holds unreferenced, when it is one that does: a merge's
/// (only its named journeys may refer to them) or a delete's or a keep's (no graph may, except
/// the journey a keep is for).
#[must_use]
pub fn guarded_identities(precondition: &Precondition) -> Option<&BTreeSet<IdentityKey>> {
    match precondition {
        Precondition::ReferencingJourneys { identities, .. }
        | Precondition::Unreferenced { identities, .. } => Some(identities),
        Precondition::Revision { .. } | Precondition::Unused { .. } => None,
    }
}

/// E6, E8: whether `graph`, which refers to the identities a precondition guards, makes it
/// stale: a journey outside the merge's named ones (or other than the one a keep is for), and
/// a route draft or version for a delete or a keep, never for a merge.
#[must_use]
pub fn refers_outside(precondition: &Precondition, graph: &GraphId) -> bool {
    match (precondition, graph) {
        (Precondition::ReferencingJourneys { journeys, .. }, GraphId::Journey(journey)) => {
            !journeys.contains(journey)
        }
        (Precondition::Unreferenced { except, .. }, GraphId::Journey(journey)) => {
            except.as_ref() != Some(journey)
        }
        (
            Precondition::Unreferenced { .. },
            GraphId::RouteDraft(_) | GraphId::RouteVersion { .. },
        ) => true,
        (
            Precondition::ReferencingJourneys { .. },
            GraphId::RouteDraft(_) | GraphId::RouteVersion { .. },
        )
        | (Precondition::Revision { .. } | Precondition::Unused { .. }, _) => false,
    }
}

/// A19: the hard-deleted id a commit at base revision 0 would bring back: a journey's or
/// route's first commit, or a proposal to create one.
#[must_use]
pub fn created_id(commit: &Commit, shape: &Shape) -> Option<DeletedId> {
    if commit.base_revision == Revision::NONE {
        DeletedId::of(&shape.domain)
    } else {
        None
    }
}

/// E6: identity creates whose key is already an identity or an alias, against the deployment
/// as it was before the commit.
fn taken_identity_keys(created: &BTreeSet<IdentityKey>, before: &Deployment) -> Vec<Violation> {
    created
        .iter()
        .filter(|key| before.identities.get(key).is_some() || before.aliases.contains_key(key))
        .map(|key| {
            violation(
                ViolationCode::IdentityKeyTaken,
                Subject::Identity(key.clone()),
                format!("identity key {key} is already an identity or an alias"),
            )
        })
        .collect()
}

/// The checks on the identities a commit creates, made before its writes are applied: each
/// key not already taken ([`taken_identity_keys`]), and, for creates riding in a journey's or
/// route's patch, the deployment within its identity limit ([`identity_count_violation`]). A
/// deployment patch is checked against the deployment revision it was validated at, and may
/// remove identities (a merge) before it creates one, so the engine's count already holds for it.
///
/// # Errors
///
/// The rejection, at once, when riding creates would overfill the deployment: the commit's
/// writes could not be applied to check anything else.
pub fn identity_create_violations(
    shape: &Shape,
    before: &Deployment,
) -> Result<Vec<Violation>, CommitError> {
    let created = &shape.created_identities;
    let mut violations = taken_identity_keys(created, before);
    if shape.domain == Domain::Deployment {
        return Ok(violations);
    }
    if let Some(full) = identity_count_violation(created, before) {
        violations.push(full);
        return Err(rejection(violations));
    }
    Ok(violations)
}

/// PRACTICES, Explicit limits: the identities a commit creates fit under
/// `identity_count_per_deployment_max` on top of those the deployment already holds. A create
/// riding in a journey patch takes no deployment revision (E6), so two patches validated
/// against the same deployment can each fit and together not; the commit is where that shows.
/// Checked before the commit's writes are applied, which could not hold the overflow.
fn identity_count_violation(
    created: &BTreeSet<IdentityKey>,
    before: &Deployment,
) -> Option<Violation> {
    let added = created
        .iter()
        .filter(|key| before.identities.get(key).is_none())
        .count();
    let exceeded = Limit::IdentityCountPerDeployment
        .check(before.identities.len() + added)
        .err()?;
    let mut found = violation(
        ViolationCode::LimitExceeded,
        Subject::Deployment,
        format!(
            "the deployment would hold {} identities, past {}",
            exceeded.count,
            exceeded.limit.name()
        ),
    );
    found.limit = Some(exceeded.limit);
    Some(found)
}

/// E6, H3: the deployment a commit produced keeps aliases off identity keys and pointing at an
/// identity, and each email on one identity.
#[must_use]
pub fn deployment_violations(deployment: &Deployment) -> Vec<Violation> {
    let mut violations = Vec::new();
    for (alias, identity) in &deployment.aliases {
        if deployment.identities.get(alias).is_some() {
            violations.push(violation(
                ViolationCode::IdentityKeyTaken,
                Subject::Identity(alias.clone()),
                format!("{alias} is both an identity and an alias"),
            ));
        }
        if deployment.identities.get(identity).is_none() {
            violations.push(violation(
                ViolationCode::IdentityUnresolved,
                Subject::Identity(alias.clone()),
                format!("alias {alias} points at {identity}, which is not an identity"),
            ));
        }
    }
    let mut holders: BTreeMap<&str, &IdentityKey> = BTreeMap::new();
    for identity in deployment.identities.values() {
        for email in &identity.emails {
            if let Some(holder) = holders.insert(email.as_str(), &identity.key) {
                violations.push(violation(
                    ViolationCode::EmailTaken,
                    Subject::Identity(identity.key.clone()),
                    format!("email {email} is held by {holder} and {}", identity.key),
                ));
            }
        }
    }
    violations
}

/// The checks on one graph a commit wrote: within `graph_bytes_max` serialized with its
/// state, and sibling ids unique (PRD Login and references). Sibling uniqueness is
/// checked here, at the end of the commit, rather than by a unique index, since a patch may
/// swap two siblings' ids and pass through a duplicate on the way.
#[must_use]
pub fn graph_violations(graph_id: &GraphId, graph: &Graph) -> Vec<Violation> {
    let mut violations = Vec::new();
    let subject = graph_subject(graph_id);
    if let Some(oversize) = oversize(subject.clone(), &serialized_len(graph)) {
        violations.push(oversize);
    }
    let mut siblings: BTreeMap<(Option<&NodeKey>, &Slug), &NodeKey> = BTreeMap::new();
    for node in graph.nodes.values() {
        if let Some(other) = siblings.insert((node.parent.as_ref(), &node.id), &node.key) {
            violations.push(violation(
                ViolationCode::DuplicateSiblingId,
                Subject::Node(node.key.clone()),
                format!(
                    "{} and {other} in {graph_id:?} are siblings with the id {}",
                    node.key, node.id
                ),
            ));
        }
    }
    violations
}

/// The size cap on the deployment record (PRACTICES, Explicit limits: graph, serialized).
#[must_use]
pub fn deployment_size_violation(deployment: &Deployment) -> Option<Violation> {
    oversize(Subject::Deployment, &serialized_len(deployment))
}

fn oversize(subject: Subject, bytes: &Result<usize, String>) -> Option<Violation> {
    let cap = usize::try_from(GRAPH_BYTES_MAX).unwrap_or(usize::MAX);
    let message = match bytes {
        Ok(bytes) if *bytes <= cap => return None,
        Ok(bytes) => format!(
            "{subject:?} would be {bytes} bytes serialized, past {} ({GRAPH_BYTES_MAX})",
            Limit::GraphBytes.name()
        ),
        Err(error) => format!("{subject:?} does not serialize: {error}"),
    };
    let mut violation = violation(ViolationCode::LimitExceeded, subject, message);
    violation.limit = Some(Limit::GraphBytes);
    Some(violation)
}

fn serialized_len<T: serde::Serialize>(value: &T) -> Result<usize, String> {
    serde_json::to_vec(value)
        .map(|bytes| bytes.len())
        .map_err(|error| error.to_string())
}

/// The subject a graph's violations name: its journey or route.
fn graph_subject(graph: &GraphId) -> Subject {
    match graph {
        GraphId::Journey(journey) => Subject::Journey(journey.clone()),
        GraphId::RouteDraft(route) | GraphId::RouteVersion { route, .. } => {
            Subject::Route(route.clone())
        }
    }
}

/// Every record of a graph, in an order a put can replay: content before state.
pub fn graph_records(graph: &Graph) -> Vec<GraphRecord> {
    let Graph {
        default_owner,
        roles,
        participation_kinds,
        nodes,
        retired_keys:
            RetiredKeys {
                nodes: retired_nodes,
                roles: retired_roles,
                kinds: retired_kinds,
            },
        state,
    } = graph;
    let mut records: Vec<GraphRecord> = Vec::new();
    records.extend(default_owner.clone().map(GraphRecord::DefaultOwner));
    records.extend(roles.values().cloned().map(GraphRecord::Role));
    records.extend(participation_kinds.values().cloned().map(GraphRecord::Kind));
    records.extend(nodes.values().cloned().map(GraphRecord::Node));
    let retired = (retired_nodes.iter().cloned().map(RetiredKey::Node))
        .chain(retired_roles.iter().cloned().map(RetiredKey::Role))
        .chain(retired_kinds.iter().cloned().map(RetiredKey::Kind));
    records.extend(retired.map(GraphRecord::RetiredKey));
    records.extend(state_records(state));
    records
}

fn state_records(state: &JourneyState) -> Vec<GraphRecord> {
    let JourneyState {
        nodes,
        ticks,
        answers,
        rationales,
        role_fills,
        pins,
        snoozes,
        overrides,
        annotations,
    } = state;
    let mut records = Vec::new();
    for (node, state) in nodes {
        let (node, state) = (node.clone(), state.clone());
        records.push(GraphRecord::NodeState { node, state });
    }
    for (node, items) in ticks {
        for item in items {
            let (node, item) = (node.clone(), item.clone());
            records.push(GraphRecord::Tick { node, item });
        }
    }
    for (decision, value) in answers {
        let (decision, value) = (decision.clone(), value.clone());
        let rationale = rationales.get(&decision).cloned();
        records.push(GraphRecord::Answer {
            decision,
            value,
            rationale,
        });
    }
    for (role, identities) in role_fills {
        let (role, identities) = (role.clone(), identities.clone());
        records.push(GraphRecord::RoleFill { role, identities });
    }
    for (node, date) in pins {
        let (node, date) = (node.clone(), *date);
        records.push(GraphRecord::Pin { node, date });
    }
    for (node, until) in snoozes {
        let (node, until) = (node.clone(), until.clone());
        records.push(GraphRecord::Snooze { node, until });
    }
    for (node, overrides) in overrides {
        let (node, overrides) = (node.clone(), overrides.clone());
        records.push(GraphRecord::Overrides { node, overrides });
    }
    records.extend(annotations.values().cloned().map(GraphRecord::Annotation));
    records
}

/// A conversation is stored whole, so it is held to the serialized size cap a graph is.
///
/// # Errors
///
/// [`StoreError::Malformed`] naming `graph_bytes_max` when it is past it.
pub fn check_conversation_size(
    conversation: &crate::records::ConversationRecord,
) -> Result<(), StoreError> {
    let bytes = serialized_len(&conversation.messages).map_err(StoreError::Backend)?;
    let cap = usize::try_from(GRAPH_BYTES_MAX).unwrap_or(usize::MAX);
    if bytes > cap {
        return Err(StoreError::Malformed(format!(
            "conversation {} is {bytes} bytes of messages, past {} ({GRAPH_BYTES_MAX})",
            conversation.id,
            Limit::GraphBytes.name()
        )));
    }
    Ok(())
}

/// A record outside the domains naming a user that does not exist.
#[must_use]
pub fn no_such_user(user: &cairn_schema::UserId) -> StoreError {
    StoreError::Malformed(format!("user {user} does not exist"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build::{self, id};
    use cairn_schema::{EventType, Record, Subject};

    #[test]
    fn a_write_outside_the_domain_is_malformed_and_so_is_an_identity_edit_riding_in() {
        let foreign = build::journey_patch("p_one", "j_one", 1)
            .event(
                EventType::NodeAdded,
                Subject::Journey(id("j_one")),
                vec![build::put_in(
                    &build::journey_graph("j_other"),
                    cairn_schema::GraphRecord::Tick {
                        node: id("n_a"),
                        item: id("item"),
                    },
                )],
            )
            .commit();
        assert!(matches!(Shape::of(&foreign), Err(StoreError::Malformed(_))));

        let edit_riding = build::journey_patch("p_three", "j_one", 1)
            .event(
                EventType::IdentityEdited,
                Subject::Identity(id("who_new")),
                vec![Write::Put(Record::Identity(build::identity(
                    "who_new",
                    "Renamed",
                    &[],
                )))],
            )
            .commit();
        assert!(matches!(
            Shape::of(&edit_riding),
            Err(StoreError::Malformed(_))
        ));
    }

    #[test]
    fn a_receipt_that_does_not_follow_the_base_revision_is_malformed() {
        let mut commit = build::create_journey("p_one", "j_one", Vec::new()).commit();
        commit.base_revision = build::revision(3);
        assert!(matches!(Shape::of(&commit), Err(StoreError::Malformed(_))));
    }

    #[test]
    fn a_receipt_moved_past_a_revision_by_what_it_advanced() {
        let journey = RevisionOf::Domain(Domain::Journey(id("j_one")));
        let deployment = RevisionOf::Domain(Domain::Deployment);
        let riding = build::create_identity(
            build::journey_patch("p_one", "j_one", 4),
            build::identity("who_new", "New", &[]),
        )
        .commit();
        let shape = Shape::of(&riding).unwrap();
        let stored = StoredReceipt::new(&riding.change_set, &shape, build::revision(7));
        let cases = [
            (&journey, 4, true),
            (&journey, 5, false),
            (&deployment, 6, true),
            (&deployment, 7, false),
            (&RevisionOf::Proposal(id("pr_one")), 0, false),
        ];
        for (of, expected, moved) in cases {
            assert_eq!(
                stored.moved_past(of, build::revision(expected)),
                moved,
                "{of:?} {expected}"
            );
        }
    }

    #[test]
    fn sibling_ids_repeat_only_under_different_parents() {
        let mut graph = Graph::default();
        for node in [
            build::action("n_a", "same", None),
            build::action("n_b", "same", Some("n_a")),
            build::action("n_c", "same", Some("n_a")),
        ] {
            graph.nodes.put(node).unwrap();
        }
        let violations = graph_violations(&build::journey_graph("j_one"), &graph);
        let codes: Vec<_> = violations.iter().map(|violation| violation.code).collect();
        assert_eq!(codes, vec![ViolationCode::DuplicateSiblingId]);
    }
}
