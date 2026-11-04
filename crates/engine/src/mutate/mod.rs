//! Mutation handlers (A17): each turns one mutation, checked against the candidate as it
//! stands at its position in the patch, into the writes that carry it out, or reports why it
//! cannot apply and writes nothing. Legality that depends on the mutation's position (a
//! state-machine row, a target that must exist, a removal that must name what it removes) is
//! checked here; invariants of the graph the patch produces are the validation stages'.

mod annotations;
mod deployment;
pub(crate) use deployment::{removal_refusals, scope_refusals};
mod graph_parts;
pub(crate) mod insertion;
mod journey;
mod lifecycle;
mod proposal;
mod removal;
mod structure;

use std::collections::{BTreeMap, BTreeSet};

use cairn_schema::{
    AgentId, DeletedId, Domain, GraphId, GraphKey, GraphRecord, IdentityKey, Journey, JourneyId,
    KeyRefs, Lineage, Mutation, Node, NodeKey, Patch, PatchTarget, Record, RecordKey,
    RevisionConflict, Subject, VersionNumber, Violation, ViolationCode, Write,
};

use crate::edit::RemovalIndex;
use crate::graph::Document;
use crate::pipeline::ApplyInputs;
use crate::records::Records;
use crate::validate::{missing_node_code, violation};

/// B11: why a journey whose status accepts no changes refuses one.
const ARCHIVED_REFUSAL: &str = "an archived journey accepts only a move to active or completed";

/// One identity merge of a patch, for the scope check on its result (E8).
pub(crate) struct ScopeMerge {
    /// The identity that absorbed the others.
    pub survivor: IdentityKey,
    /// Each identity absorbed, with the journey it was kept to when merged.
    pub absorbed: Vec<(IdentityKey, Option<JourneyId>)>,
}

/// A person removed with the journey they were kept to, for the reference check on the result
/// of the patch (E8).
pub(crate) struct KeptRemoval {
    /// The person.
    pub identity: IdentityKey,
    /// The person's key and the aliases that resolved to them, which no graph may still name.
    pub keys: BTreeSet<IdentityKey>,
}

/// One apply in progress: the candidate the mutations so far produced, and what later stages
/// need to know about them.
pub(crate) struct Session<'a> {
    /// The patch.
    pub patch: &'a Patch,
    /// The clock and actor.
    pub inputs: &'a ApplyInputs,
    /// The records as the mutations so far left them.
    pub candidate: Records,
    /// Every violation found so far (A15).
    pub violations: Vec<Violation>,
    /// Revisions the patch named that have moved on (H5).
    pub conflicts: Vec<RevisionConflict>,
    /// The position of the mutation being applied.
    pub ordinal: u32,
    /// Within an applied proposal, the position of the proposal's own mutation.
    pub inner: Option<u32>,
    /// Within an applied proposal, the agent that drafted it: the agent its mutations act as.
    pub proposing_agent: Option<AgentId>,
    /// Nodes a guarded transition moved (D4), with the mutation that moved them.
    pub guarded: BTreeMap<NodeKey, u32>,
    /// Nodes started in this patch, with the mutation that started them.
    pub started: BTreeMap<NodeKey, u32>,
    /// Nodes completed in this patch, with the mutation that completed them.
    pub completed: BTreeMap<NodeKey, u32>,
    /// Nodes given a guard bypass in this patch, with the event holding it.
    pub bypassed: BTreeMap<NodeKey, u32>,
    /// Nodes whose bypass an agent gave in this patch (G5): the guards stage refuses it past
    /// an unticked item kept for a person.
    pub agent_bypassed: BTreeSet<NodeKey>,
    /// Nodes snoozed in this patch, with the mutation that snoozed them (B6).
    pub snoozed: BTreeMap<NodeKey, u32>,
    /// Nodes an unsnooze named that hold no snooze of their own but sit under a container
    /// with one, with the mutation that named them: refused on the graph the patch produces
    /// while a container's snooze still holds over them (B6).
    pub unsnoozed_through: BTreeMap<NodeKey, u32>,
    /// Identities created in this patch (E6).
    pub created_identities: BTreeSet<IdentityKey>,
    /// Route versions published in this patch.
    pub published: Vec<Lineage>,
    /// The version number a change to the patch's route publishes (A11): one past its latest.
    pub next_version: VersionNumber,
    /// Whether the patch has started that version in the candidate, which its first change
    /// to the route's graph does.
    pub publishing: bool,
    /// Identities written in this patch with a journey they are kept to (E8).
    pub kept_identities: BTreeSet<IdentityKey>,
    /// Identities this patch edited to be kept to a journey they were not kept to (E8).
    pub scope_edits: BTreeSet<IdentityKey>,
    /// Each identity merge of the patch: the survivor, and each merged identity with the
    /// journey it was kept to when merged (E8).
    pub scope_merges: Vec<ScopeMerge>,
    /// The people removed with the journeys the patch deletes (E8).
    pub kept_removals: Vec<KeptRemoval>,
    /// Journeys the identity merges in this patch are checked against, every merge's (E6).
    pub merge_checked: BTreeSet<JourneyId>,
    /// The journeys and routes this patch deletes (A19).
    pub deleted: BTreeSet<DeletedId>,
    /// What node removals reach in the patch's graph, built at the first removal and kept
    /// up to date by every later write (A18; [`RemovalIndex`]).
    pub removal_index: Option<RemovalIndex>,
    /// The operations this patch's removals spent, the index's building included: the
    /// cost test budgets it.
    pub removal_operations: u64,
}

/// Which targets a mutation applies to, and which handler applies it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Scope {
    /// A journey's lifecycle and lineage.
    Journey,
    /// A journey's state.
    JourneyState,
    /// A route: its lifecycle.
    Route,
    /// A journey's graph, or a route's next version.
    Graph,
    /// A journey's graph only: a route takes no inserted copy of another route.
    JourneyGraph,
    /// The deployment: identities, and hard deletion of journeys and routes.
    Deployment,
    /// Any domain: an identity create rides in any patch (E6).
    AnyDomain,
    /// Any domain: a proposal applies to its own destination (I6).
    Apply,
    /// A proposal (I6).
    Proposal,
}

/// The handler of `mutation`. A graph edit is any mutation `Mutation::edits_graph` names, the
/// one list of them: what no arm here takes is one, and its handler matches it exhaustively.
fn scope(mutation: &Mutation) -> Scope {
    match mutation {
        Mutation::CreateJourney { .. }
        | Mutation::EditJourney { .. }
        | Mutation::SetJourneyStatus { .. } => Scope::Journey,
        Mutation::Transition { .. }
        | Mutation::Answer { .. }
        | Mutation::SetRecordedDate { .. }
        | Mutation::FillRole { .. }
        | Mutation::ClearRoleFill { .. }
        | Mutation::SetPin { .. }
        | Mutation::ShiftPin { .. }
        | Mutation::ClearPin { .. }
        | Mutation::Snooze { .. }
        | Mutation::Unsnooze { .. }
        | Mutation::ApplyOverride { .. }
        | Mutation::RemoveOverride { .. }
        | Mutation::SetAtomic { .. }
        | Mutation::SetTicked { .. }
        | Mutation::AddAnnotation { .. }
        | Mutation::EditAnnotation { .. }
        | Mutation::RemoveAnnotation { .. } => Scope::JourneyState,
        Mutation::CreateRoute { .. }
        | Mutation::EditRoute { .. }
        | Mutation::SetRouteRetired { .. }
        | Mutation::SaveAsRoute { .. } => Scope::Route,
        Mutation::InsertRoute { .. } => Scope::JourneyGraph,
        Mutation::EditIdentity { .. }
        | Mutation::MergeIdentities { .. }
        | Mutation::DeleteIdentity { .. }
        | Mutation::DeleteJourney { .. }
        | Mutation::DeleteRoute { .. } => Scope::Deployment,
        Mutation::CreateIdentity { .. } => Scope::AnyDomain,
        Mutation::ApplyProposal { .. } => Scope::Apply,
        Mutation::CreateProposal { .. }
        | Mutation::EditProposal { .. }
        | Mutation::ExtendProposal { .. }
        | Mutation::DiscardProposal {} => Scope::Proposal,
        _ => {
            assert!(
                mutation.edits_graph(),
                "a mutation no scope names edits a graph"
            );
            Scope::Graph
        }
    }
}

/// Applies one mutation to the session's candidate, appending the writes it made to `delta`
/// (none when it was rejected; the violation is recorded).
pub(crate) fn apply(session: &mut Session<'_>, mutation: &Mutation, delta: &mut Vec<Write>) {
    assert!(
        session.inner.is_none() || !mutation.edits_a_proposal(),
        "a proposal's content never holds proposal mutations"
    );
    if let Err((code, message)) = session.admits(mutation) {
        session.reject(code, None, message);
        return;
    }
    // A11: a change to a route's graph publishes the next version, started before the first.
    if matches!(session.patch.target, PatchTarget::Route(_)) && mutation.edits_graph() {
        let Some(started) = lifecycle::start_version(session) else {
            return;
        };
        for write in started {
            session.candidate.write(&write);
            delta.push(write);
        }
    }
    let found_before = session.violations.len();
    let writes = match scope(mutation) {
        Scope::Journey | Scope::Route => lifecycle::apply(session, mutation),
        Scope::JourneyState => journey::apply(session, mutation),
        Scope::Graph | Scope::JourneyGraph => structure::apply(session, mutation),
        Scope::Deployment | Scope::AnyDomain => deployment::apply(session, mutation),
        Scope::Apply => proposal::apply_to_destination(session, mutation, delta),
        Scope::Proposal => proposal::apply(session, mutation),
    };
    // A rejected mutation writes nothing (A15: nothing partial), and every write stays in
    // the patch's domain, or the deployment for an identity create (E6); a deployment patch
    // also removes the journeys and routes it deletes whole (A19).
    assert!(writes.is_empty() || session.violations.len() == found_before);
    let domain = session.domain();
    assert!(writes.iter().all(|write| {
        let deletes = domain == Domain::Deployment
            && matches!(
                write,
                Write::Remove(RecordKey::Domain(Domain::Journey(_) | Domain::Route(_)))
            );
        deletes
            || write.keys().into_iter().all(|key| {
                let written = key.domain();
                written == domain
                    || written == Domain::Deployment
                    || matches!(key, RecordKey::Graph(GraphId::RouteVersion { .. }))
            })
    }));
    for write in writes {
        session.candidate.write(&write);
        session.index_write(&write);
        delta.push(write);
    }
    // A11: creating a route publishes its first version, empty or with what follows.
    if matches!(mutation, Mutation::CreateRoute { .. })
        && session.violations.len() == found_before
        && let Some(started) = lifecycle::start_version(session)
    {
        for write in started {
            session.candidate.write(&write);
            delta.push(write);
        }
    }
}

/// The version a change to the target publishes: one past its route's latest, or the first.
fn next_version(target: &PatchTarget, records: &Records) -> VersionNumber {
    let PatchTarget::Route(id) = target else {
        return VersionNumber::FIRST;
    };
    records
        .routes
        .get(id)
        .and_then(|route| route.versions.iter().next_back().copied())
        .map_or(VersionNumber::FIRST, VersionNumber::next)
}

impl<'a> Session<'a> {
    /// A session over a clone of the records the host loaded.
    pub(crate) fn new(patch: &'a Patch, inputs: &'a ApplyInputs, candidate: Records) -> Self {
        Session {
            patch,
            inputs,
            next_version: next_version(&patch.target, &candidate),
            publishing: false,
            candidate,
            violations: Vec::new(),
            conflicts: Vec::new(),
            ordinal: 0,
            inner: None,
            proposing_agent: None,
            guarded: BTreeMap::new(),
            started: BTreeMap::new(),
            completed: BTreeMap::new(),
            bypassed: BTreeMap::new(),
            agent_bypassed: BTreeSet::new(),
            snoozed: BTreeMap::new(),
            unsnoozed_through: BTreeMap::new(),
            created_identities: BTreeSet::new(),
            kept_identities: BTreeSet::new(),
            scope_edits: BTreeSet::new(),
            scope_merges: Vec::new(),
            kept_removals: Vec::new(),
            published: Vec::new(),
            merge_checked: BTreeSet::new(),
            deleted: BTreeSet::new(),
            removal_index: None,
            removal_operations: 0,
        }
    }
}

impl Session<'_> {
    /// The agent the mutation being applied acts as, if any: the event's actor (J1). Within
    /// an applied proposal that is the agent that drafted it, not the person confirming
    /// (G5, I6, I7).
    pub(crate) fn acting_agent(&self) -> Option<&AgentId> {
        if self.inner.is_some() {
            self.proposing_agent.as_ref()
        } else {
            self.inputs.actor.agent.as_ref()
        }
    }

    /// Folds a write the candidate has just taken into the removal index (A18), or drops
    /// the index when the write replaced its graph wholesale.
    fn index_write(&mut self, write: &Write) {
        let Some(mut index) = self.removal_index.take() else {
            return;
        };
        let Some(id) = self.graph_id() else {
            return;
        };
        let kept = match self.candidate.graph(&id) {
            Some(graph) => index.observe(&id, graph, write),
            None => false,
        };
        self.removal_operations += index.take_operations();
        if kept {
            self.removal_index = Some(index);
        }
    }

    /// Why the patch's target does not take a mutation of `scope`.
    fn not_for_target(&self, scope: Scope) -> String {
        if scope == Scope::JourneyGraph {
            "a route takes no inserted copy of another route; insert routes into journeys"
                .to_owned()
        } else {
            format!(
                "this mutation does not apply to {}",
                self.patch.target.domain()
            )
        }
    }

    /// Whether the patch's target takes this mutation at this point: the right kind of
    /// target, existing (or not, for a create), and not archived (B11).
    fn admits(&self, mutation: &Mutation) -> Result<(), (ViolationCode, String)> {
        let scope = scope(mutation);
        let fits = match &self.patch.target {
            PatchTarget::Journey(_) => matches!(
                scope,
                Scope::Journey
                    | Scope::JourneyState
                    | Scope::Graph
                    | Scope::JourneyGraph
                    | Scope::AnyDomain
                    | Scope::Apply
            ),
            PatchTarget::Route(_) => {
                matches!(
                    scope,
                    Scope::Route | Scope::Graph | Scope::AnyDomain | Scope::Apply
                )
            }
            PatchTarget::Deployment => {
                matches!(scope, Scope::Deployment | Scope::AnyDomain | Scope::Apply)
            }
            PatchTarget::Proposal { .. } => scope == Scope::Proposal,
        };
        if !fits {
            let message = self.not_for_target(scope);
            return Err((ViolationCode::MutationNotForTarget, message));
        }
        // A proposal's own mutations may create its destination, so applying one does not
        // need the target to exist yet; everything else, a riding identity create included,
        // does (an identity create rides in a patch to something).
        let rides = scope == Scope::Apply;
        match &self.patch.target {
            PatchTarget::Journey(id) => self.admits_in_journey(id, mutation, rides),
            PatchTarget::Route(id) if !rides => {
                let route = self.candidate.routes.get(id);
                let create = matches!(mutation, Mutation::CreateRoute { .. });
                match (route, create) {
                    (Some(_), true) => {
                        Err((ViolationCode::TargetExists, format!("route {id} exists")))
                    }
                    (None, true)
                        if self
                            .candidate
                            .deleted
                            .contains_key(&DeletedId::Route(id.clone())) =>
                    {
                        Err((
                            ViolationCode::DeletedId,
                            format!("route {id} was deleted and its id is never reused"),
                        ))
                    }
                    (None, false) => Err((
                        ViolationCode::TargetMissing,
                        format!("route {id} does not exist"),
                    )),
                    (Some(_) | None, true | false) => Ok(()),
                }
            }
            PatchTarget::Route(_) | PatchTarget::Deployment | PatchTarget::Proposal { .. } => {
                Ok(())
            }
        }
    }

    /// Whether the patch, or a proposal it applies, holds a `create_journey`, so an identity
    /// create before it rides in a patch to a journey that exists once the patch has applied
    /// (the identity stage checks the result: E8).
    fn creates_journey(&self) -> bool {
        let creates = |mutation: &Mutation| matches!(mutation, Mutation::CreateJourney { .. });
        self.patch
            .mutations
            .as_slice()
            .iter()
            .any(|mutation| match mutation {
                Mutation::ApplyProposal { proposal, .. } => self
                    .candidate
                    .proposals
                    .get(proposal)
                    .is_some_and(|held| held.draft.mutations.as_slice().iter().any(creates)),
                other => creates(other),
            })
    }

    /// A journey patch: the archived write ban holds for every mutation, identity creates
    /// included (B11, A19); a proposal apply is let through to have each of its own mutations
    /// held to it. Other mutations need the journey to exist, and a create needs it not to.
    fn admits_in_journey(
        &self,
        id: &JourneyId,
        mutation: &Mutation,
        rides: bool,
    ) -> Result<(), (ViolationCode, String)> {
        let status = self
            .candidate
            .journeys
            .get(id)
            .map(|journey| journey.header.status);
        // What a journey that accepts no changes still takes: a move its status allows. Its
        // hard deletion is the deployment's patch (A19).
        let exempt = match mutation {
            Mutation::SetJourneyStatus { status: to } => {
                status.is_some_and(|from| from.moves().contains(to))
            }
            _ => false,
        };
        if status.is_some_and(|status| !status.accepts_changes()) && !exempt && !rides {
            return Err((ViolationCode::ArchivedJourney, ARCHIVED_REFUSAL.to_owned()));
        }
        if rides {
            return Ok(());
        }
        let create = matches!(mutation, Mutation::CreateJourney { .. });
        let Some(_) = self.candidate.journeys.get(id) else {
            let awaits_creation =
                matches!(mutation, Mutation::CreateIdentity { .. }) && self.creates_journey();
            if !create && !awaits_creation {
                return Err((
                    ViolationCode::TargetMissing,
                    format!("journey {id} does not exist"),
                ));
            }
            if self
                .candidate
                .deleted
                .contains_key(&DeletedId::Journey(id.clone()))
            {
                return Err((
                    ViolationCode::DeletedId,
                    format!("journey {id} was deleted and its id is never reused"),
                ));
            }
            return Ok(());
        };
        if create {
            return Err((ViolationCode::TargetExists, format!("journey {id} exists")));
        }
        Ok(())
    }

    /// Records a violation at the current mutation, about `node` when given; the pipeline
    /// gives it its path once, from one tree, when the patch is rejected.
    pub(crate) fn reject(
        &mut self,
        code: ViolationCode,
        node: Option<&NodeKey>,
        message: impl Into<String>,
    ) {
        let mut found = violation(code, message);
        if let Some(inner) = self.inner {
            found.message = format!("proposal mutation {inner}: {}", found.message);
        }
        found.at.mutation = Some(self.ordinal);
        if let Some(node) = node {
            found.at.subject = Some(Subject::Node(node.clone()));
        }
        self.violations.push(found);
    }

    /// The graph the patch edits: its journey's, or the next version of its route.
    pub(crate) fn graph_id(&self) -> Option<GraphId> {
        match &self.patch.target {
            PatchTarget::Journey(id) => Some(GraphId::Journey(id.clone())),
            PatchTarget::Route(id) => Some(GraphId::RouteVersion {
                route: id.clone(),
                version: self.next_version,
            }),
            PatchTarget::Deployment | PatchTarget::Proposal { .. } => None,
        }
    }

    /// The graph the patch edits, as the candidate holds it.
    pub(crate) fn graph(&self) -> Option<&Document> {
        self.graph_id().and_then(|id| self.candidate.graph(&id))
    }

    /// The patch's journey, as the candidate holds it.
    pub(crate) fn journey(&self) -> Option<&Journey> {
        match &self.patch.target {
            PatchTarget::Journey(id) => self.candidate.journeys.get(id),
            PatchTarget::Route(_) | PatchTarget::Deployment | PatchTarget::Proposal { .. } => None,
        }
    }

    /// Whether the patch's graph has the node; a violation when it does not.
    pub(crate) fn require(&mut self, key: &NodeKey) -> bool {
        let graph = self.graph();
        let found = graph.is_some_and(|graph| graph.nodes.get(key).is_some());
        if !found {
            let code = graph.map_or(ViolationCode::UnresolvedReference, |graph| {
                missing_node_code(graph, key)
            });
            self.reject(code, Some(key), format!("no node {key} in this graph"));
        }
        found
    }

    /// The node with `key` in the patch's graph, borrowed: a node can hold many resources,
    /// so handlers look rather than copy.
    pub(crate) fn node(&self, key: &NodeKey) -> Option<&Node<KeyRefs>> {
        self.graph().and_then(|graph| graph.nodes.get(key))
    }

    /// A write of a record in the patch's graph.
    pub(crate) fn put(&self, record: GraphRecord) -> Write {
        let Some(graph) = self.graph_id() else {
            unreachable!("graph records are written only in patches to a journey or route")
        };
        Write::Put(Record::Graph { graph, record })
    }

    /// A removal of a record in the patch's graph.
    pub(crate) fn remove(&self, key: GraphKey) -> Write {
        let Some(graph) = self.graph_id() else {
            unreachable!("graph records are removed only in patches to a journey or route")
        };
        Write::Remove(RecordKey::InGraph { graph, key })
    }

    /// The patch's domain.
    pub(crate) fn domain(&self) -> Domain {
        self.patch.target.domain()
    }
}
