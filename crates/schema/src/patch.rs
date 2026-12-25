//! The patch, the only write primitive (A17), and its closed set of mutations. A patch
//! targets one domain, or a proposal within one, names the base revision it was drafted
//! against, and carries mutations that apply in order. Scenario fixtures and the API write
//! them the same way:
//!
//! ```yaml
//! id: p_answer-scope
//! target: {journey: j_eval}
//! base_revision: 4
//! mutations:
//! - op: answer
//!   decision: n_scope
//!   value: {single_choice: narrow}
//! - op: transition
//!   node: n_plan
//!   transition: start
//! ```

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::attachment::{AnnotationBody, Resource};
use crate::collections::{BoundedVec, CollectionError, MutationCountPerPatch};
use crate::domain::{Domain, Identity, JourneyStatus, Lineage};
use crate::field::{NodeField, NodeFieldValue};
use crate::graph::{Edge, ParticipationKind, Role};
use crate::id::{
    AttachmentKey, IdentityKey, InsertionKey, JourneyId, KindKey, NodeKey, PatchId, ProposalId,
    RoleKey, RouteId, Slug,
};
use crate::node::{IdentitySet, Node, ParticipationSource};
use crate::number::{Revision, SignedDays};
use crate::proposal::ProposalDraft;
use crate::refs::{KeyRefs, Named};
use crate::state::{AnswerValue, OverrideKind, SnoozeTarget};
use crate::text::{Markdown, Reason, Title};
use crate::when::When;
use jiff::civil::Date;

// PRD: A17.
/// What a patch targets: a domain, or a proposal within its destination domain.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum PatchTarget {
    /// A journey.
    Journey(JourneyId),
    /// A route: its header and its versions.
    Route(RouteId),
    /// The deployment.
    Deployment,
    // PRD: I6.
    /// A proposal, by id, within its destination domain.
    Proposal {
        /// The proposal.
        id: ProposalId,
        /// Its destination domain.
        destination: Domain,
    },
}

impl From<Domain> for PatchTarget {
    /// The domain itself as a target.
    fn from(domain: Domain) -> Self {
        match domain {
            Domain::Journey(id) => PatchTarget::Journey(id),
            Domain::Route(id) => PatchTarget::Route(id),
            Domain::Deployment => PatchTarget::Deployment,
        }
    }
}

impl PatchTarget {
    /// The domain the patch belongs to: the target domain, or a proposal's destination.
    #[must_use]
    pub fn domain(&self) -> Domain {
        match self {
            PatchTarget::Journey(id) => Domain::Journey(id.clone()),
            PatchTarget::Route(id) => Domain::Route(id.clone()),
            PatchTarget::Deployment => Domain::Deployment,
            PatchTarget::Proposal { destination, .. } => destination.clone(),
        }
    }
}

/// A journey's or route's mutations in one patch: at least one, at most
/// `mutation_count_per_patch_max`, in the order they apply.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(
    try_from = "BoundedVec<Mutation, MutationCountPerPatch>",
    into = "BoundedVec<Mutation, MutationCountPerPatch>"
)]
#[schemars(with = "BoundedVec<Mutation, MutationCountPerPatch>")]
pub struct Mutations(BoundedVec<Mutation, MutationCountPerPatch>);

impl Mutations {
    /// Checks the count.
    ///
    /// # Errors
    ///
    /// When there are none or too many.
    pub fn new(mutations: Vec<Mutation>) -> Result<Self, CollectionError> {
        Self::try_from(BoundedVec::new(mutations)?)
    }

    /// The mutations, in order.
    #[must_use]
    pub fn as_slice(&self) -> &[Mutation] {
        self.0.as_slice()
    }

    /// The number of mutations: the number of events an accepted patch emits (J2).
    #[must_use]
    pub fn len(&self) -> usize {
        self.0.len()
    }

    /// Always false: a patch has at least one mutation.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl TryFrom<BoundedVec<Mutation, MutationCountPerPatch>> for Mutations {
    type Error = CollectionError;

    fn try_from(
        mutations: BoundedVec<Mutation, MutationCountPerPatch>,
    ) -> Result<Self, CollectionError> {
        if mutations.is_empty() {
            return Err(CollectionError::Empty);
        }
        Ok(Self(mutations))
    }
}

impl From<Mutations> for BoundedVec<Mutation, MutationCountPerPatch> {
    fn from(mutations: Mutations) -> Self {
        mutations.0
    }
}

// PRD: A17, H5.
/// A patch.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Patch {
    // PRD: H5.
    /// The client-generated id that makes a resubmission safe.
    pub id: PatchId,
    /// The domain or proposal it targets.
    pub target: PatchTarget,
    // PRD: A17.
    /// The target's revision the patch was drafted against; 0 creates the target.
    pub base_revision: Revision,
    // PRD: E6, H5.
    /// The deployment revision a journey patch that writes an identity reference was validated
    /// against.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deployment_revision: Option<Revision>,
    /// The mutations, in order.
    pub mutations: Mutations,
}

// PRD: B13.
/// What a route's role becomes in the graph it is inserted into.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum RoleChoice {
    /// A role the graph has.
    Existing(RoleKey),
    /// A new role, minted from the insertion.
    Add,
}

// PRD: B13.
/// What a route's participation kind becomes in the graph it is inserted into.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum KindChoice {
    /// A kind the graph has.
    Existing(KindKey),
    /// A new kind, minted from the insertion.
    Add,
}

// PRD: B13, C19.
/// What the person has chosen to map: the route's roles and kinds they pointed at a graph key
/// or at a new one. A role or kind not named takes its default.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct InsertionAsk {
    /// Per route role key.
    #[serde(default)]
    pub roles: BTreeMap<RoleKey, RoleChoice>,
    /// Per route kind key.
    #[serde(default)]
    pub kinds: BTreeMap<KindKey, KindChoice>,
}

// PRD: B13, C19.
/// What inserting a route version into a journey asks and does by default: where each role and
/// kind of the route lands, which nodes are left out, and which roots are placed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct InsertionPlan {
    /// One row per role of the route.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub roles: Vec<InsertionRow>,
    /// One row per participation kind of the route.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub kinds: Vec<InsertionRow>,
    /// The route nodes left out: its decisions that fill a role the graph already fills.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub omit: Vec<NodeKey>,
    /// The route's top-level nodes that are placed.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub roots: Vec<NodeKey>,
}

/// One role or kind of the route and where it lands.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct InsertionRow {
    /// The route's key for it.
    pub key: String,
    /// The graph key it becomes; none for a new one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub existing: Option<String>,
    /// The graph keys it may be mapped onto: those of the same cardinality.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
    /// Roles only: the graph already fills the role the row lands on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filled: Option<InsertionFilled>,
}

/// A role the graph already fills, and the route's decisions that fill it which are left out.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct InsertionFilled {
    /// The graph's decision that fills it; none when it is filled directly in a journey.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<NodeKey>,
    /// The route's decisions that fill it, left out.
    pub left_out: Vec<NodeKey>,
}

/// One end of an edge an insertion adds: a node of the route, or of the graph.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum EdgeEnd {
    /// A node by its key in the route version.
    Route(NodeKey),
    /// A node by its key in the graph.
    Host(NodeKey),
}

// PRD: B13.
/// An edge an insertion adds: `node` requires `requires`, one end in the route and the
/// other in the graph.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(deny_unknown_fields)]
pub struct InsertedEdge {
    /// The dependent.
    pub node: EdgeEnd,
    /// What it requires.
    pub requires: EdgeEnd,
}

// PRD: D1.
/// A state-machine transition. Answering a decision is [`Mutation::Answer`]; the dates a
/// start or finish records default to today and are edited with
/// [`Mutation::SetRecordedDate`].
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Transition {
    /// `todo` to `active` (deliverable, action).
    Start,
    /// `active` to `todo`.
    Stop,
    /// To `done` (deliverable, action, milestone). A guard's evidence must exist once the
    /// patch applies: add the note (on this node itself) or ticks in the same patch.
    #[schemars(extend("x-sketch" = true))]
    Complete,
    // PRD: D4.
    /// To `done` without the evidence the guards need, recording which; only when the
    /// person says to. A deliverable or action only.
    #[schemars(extend("x-sketch" = true))]
    CompleteAnyway {
        /// Why, when the person gave a reason. Leave the field out for none.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reason: Option<Reason>,
    },
    // PRD: D1.
    /// To `skipped`, with the reason a skip requires.
    Skip {
        /// Why.
        reason: Reason,
    },
    // PRD: D1, D1a.
    /// A group to `done`, with a reason: it reads done and its unfinished work reads
    /// skipped, until `reopen`.
    #[schemars(extend("x-sketch" = true))]
    MarkDone {
        /// Why.
        reason: Reason,
    },
    // PRD: D1.
    /// Back to the initial state (always allowed).
    Reopen,
}

// PRD: F1, F2.
/// Which recorded date a [`Mutation::SetRecordedDate`] edits.
#[derive(
    Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum RecordedEnd {
    /// The start date of started work.
    Start,
    /// The finish date: a milestone's actual date, or when work was done or decided.
    Finish,
}

/// An override to apply.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub enum Override {
    /// Treat the node as relevant.
    ForceInclude {
        /// Why.
        reason: Reason,
    },
    /// Exempt the node's subtree from an ancestor's skip.
    Keep {
        /// Why.
        reason: Reason,
    },
}

impl Override {
    /// The override's kind.
    #[must_use]
    pub fn kind(&self) -> OverrideKind {
        match self {
            Override::ForceInclude { .. } => OverrideKind::ForceInclude,
            Override::Keep { .. } => OverrideKind::Keep,
        }
    }
}

/// One participation, by node and kind.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(deny_unknown_fields)]
pub struct ParticipationRef {
    /// The node.
    pub node: NodeKey,
    /// The kind.
    pub kind: KindKey,
}

// PRD: A18.
/// Everything a node removal removes, as its author saw it: the subtree, every edge
/// incident to it, and everything attached to those nodes. If anything else is attached
/// when the patch applies, the patch is rejected rather than widening the removal.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(deny_unknown_fields)]
pub struct Removal {
    /// The node removed.
    pub node: NodeKey,
    /// Its descendants.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub descendants: BTreeSet<NodeKey>,
    /// Every explicit edge into or out of the node or a descendant.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub edges: BTreeSet<Edge>,
    /// Their resources.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub resources: BTreeSet<AttachmentKey>,
    /// Their notes and links, artifacts included.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub annotations: BTreeSet<AttachmentKey>,
    /// Their participations.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub participations: BTreeSet<ParticipationRef>,
}

impl Removal {
    /// The node and its descendants.
    pub fn nodes(&self) -> impl Iterator<Item = &NodeKey> {
        std::iter::once(&self.node).chain(&self.descendants)
    }
}

/// Declares [`Mutation`] and, from the same variants, [`MutationByOp`]. A parser that tracks
/// paths loses them below the tag of an internally tagged enum; the same variants tagged
/// externally keep them.
macro_rules! mutations {
    (
        $(#[$attr:meta])*
        pub enum Mutation { $($variants:tt)* }
    ) => {
        $(#[$attr])*
        pub enum Mutation { $($variants)* }

        /// The mutations as `{<op>: {fields}}`, parsed only to find where a mutation that
        /// [`Mutation`] refused is wrong.
        #[derive(Deserialize, JsonSchema)]
        #[serde(rename_all = "snake_case", deny_unknown_fields)]
        #[expect(dead_code, reason = "parsed to find a fault, never read")]
        enum MutationByOp { $($variants)* }
    };
}

/// Where a mutation written as `{op, fields}` is first wrong: the path below the mutation
/// and what is wrong there. `None` when it parses or is not an object with an `op`.
#[must_use]
pub fn mutation_fault(mutation: &serde_json::Value) -> Option<(String, String)> {
    let mut fields = mutation.as_object()?.clone();
    let op = fields.remove("op")?.as_str()?.to_owned();
    let by_op = serde_json::json!({ op.as_str(): fields });
    let error = serde_path_to_error::deserialize::<_, MutationByOp>(by_op).err()?;
    let path = error.path().to_string();
    let below = path.strip_prefix(&op).unwrap_or(&path);
    Some((
        below.trim_start_matches('.').to_owned(),
        error.into_inner().to_string(),
    ))
}

mutations! {
// PRD: J2.
// PRD: glossary, Mutation.
// PRD: glossary, Structural change.
/// One change within a patch, each emitting one event. The
/// set covers every change a patch can make; [`Mutation::change_class`] sorts each into
/// structural or state.
//
// A mutation without arguments is an empty struct variant, not a unit one: serde lets a unit
// variant of an internally tagged enum ignore unknown fields, so `{op: discard_proposal,
// proposal: pr_other}` would parse as a discard of the target proposal. A struct variant rejects
// them; the wire form `{op: discard_proposal}` is the same either way.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Mutation {
    // Journey lifecycle (A17, B1, B11, A19).
    // PRD: B1.
    /// Create the target journey, empty or from a route version.
    CreateJourney {
        /// The name.
        name: Title,
        /// The description.
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<Markdown>,
        /// Who is responsible for the journey as a whole; none when absent. Nobody is an
        /// owner by default, the creator included.
        #[serde(default, skip_serializing_if = "IdentitySet::is_empty")]
        owners: IdentitySet,
        /// The route version to copy, or none for an empty journey.
        #[serde(skip_serializing_if = "Option::is_none")]
        from: Option<Lineage>,
    },
    /// Rename or redescribe the journey, or change its owners. The description is set as
    /// given (absent clears it).
    EditJourney {
        /// The name.
        name: Title,
        /// The description.
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<Markdown>,
        /// Who is responsible for the journey as a whole: absent keeps the owners it has, a
        /// list replaces them, an empty list clears them.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        owners: Option<IdentitySet>,
    },
    // PRD: B11.
    /// Change the journey's status.
    SetJourneyStatus {
        /// The new status. Completing or archiving a journey is the person's call.
        #[schemars(extend("x-sketch" = true))]
        status: JourneyStatus,
    },

    // Route lifecycle (A11, A13, A19).
    /// Create the target route and publish its first version: empty, or holding the graph
    /// the same patch builds.
    CreateRoute {
        /// The name.
        name: Title,
        /// The description.
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<Markdown>,
    },
    /// Rename or redescribe the route.
    EditRoute {
        /// The name.
        name: Title,
        /// The description.
        #[serde(skip_serializing_if = "Option::is_none")]
        description: Option<Markdown>,
    },
    /// Retire the route (hide it from new-journey creation) or bring it back.
    SetRouteRetired {
        /// Retired or not.
        retired: bool,
    },
    // PRD: B8, B15.
    /// Ask Cairn to draft a journey's structure, keys kept, as the content of a route: the
    /// route's next version, or its first with the `create_route` before this one. Written
    /// only to a proposal, alone or after that `create_route`; Cairn replaces it with the
    /// mutations that build the structure, so it is never applied itself.
    SaveAsRoute {
        /// The journey whose structure is saved.
        journey: JourneyId,
    },

    // Graph structure (A1, B4, A18).
    /// Add a node.
    AddNode {
        /// The node, with its key.
        node: Node<KeyRefs>,
    },
    /// Change one field of a node.
    SetNodeField {
        /// The node.
        node: NodeKey,
        /// The field and its new value.
        value: NodeFieldValue<KeyRefs>,
    },
    // PRD: B7.
    /// Replace a node whole, `requires` included, as a kind or answer-type change does.
    ReplaceNode {
        /// The node, with its key.
        node: Node<KeyRefs>,
    },
    // PRD: A18.
    /// Remove a node and everything its removal names.
    RemoveNode {
        /// Exactly what the removal takes with it. In a journey, get it from `get_node` with
        /// `removal` true and clear its `outside_references` in the same patch
        /// (`set_node_field` on the holder's field, `edit_resource`, or `unsnooze`). In a
        /// route, assemble it from `get_route`.
        #[schemars(extend("x-sketch" = true))]
        removal: Removal,
    },
    /// Add an explicit edge.
    AddEdge {
        /// The edge.
        edge: Edge,
    },
    /// Remove an explicit edge.
    RemoveEdge {
        /// The edge.
        edge: Edge,
    },
    // PRD: A6.
    /// Add a role.
    AddRole {
        /// The role.
        role: Role<KeyRefs>,
    },
    /// Change a role's id, title, or cardinality.
    EditRole {
        /// The role as it should be.
        role: Role<KeyRefs>,
    },
    // PRD: A18.
    /// Remove a role no participation or `fills_role` references.
    RemoveRole {
        /// The role.
        role: RoleKey,
    },
    // PRD: A7.
    /// Declare a participation kind.
    AddParticipationKind {
        /// The kind.
        kind: ParticipationKind<KeyRefs>,
    },
    /// Change a participation kind's id, title, or cardinality.
    EditParticipationKind {
        /// The kind as it should be.
        kind: ParticipationKind<KeyRefs>,
    },
    /// Remove a participation kind nothing references.
    RemoveParticipationKind {
        /// The kind.
        kind: KindKey,
    },
    // PRD: A6.
    /// Set or clear the graph's `default_owner` role.
    SetDefaultOwner {
        /// The role, or none.
        #[serde(skip_serializing_if = "Option::is_none")]
        role: Option<RoleKey>,
    },
    // PRD: E2, B5.
    /// Set a node's participation of one kind.
    SetParticipation {
        /// The node.
        node: NodeKey,
        /// The kind.
        kind: KindKey,
        /// Its source.
        source: ParticipationSource<KeyRefs>,
    },
    // PRD: E2.
    /// Remove a node's participation of one kind, restoring inheritance.
    ClearParticipation {
        /// The node.
        node: NodeKey,
        /// The kind.
        kind: KindKey,
    },
    // PRD: A10.
    /// Add a resource to a node.
    AddResource {
        /// The node.
        node: NodeKey,
        /// The resource, with its key.
        resource: Resource<KeyRefs>,
    },
    /// Replace a resource.
    EditResource {
        /// The node.
        node: NodeKey,
        /// The resource as it should be.
        resource: Resource<KeyRefs>,
    },
    /// Remove a resource.
    RemoveResource {
        /// The node.
        node: NodeKey,
        /// The resource.
        resource: AttachmentKey,
    },
    // PRD: B13.
    /// Insert a published route version into a journey under a parent, wired to the graph's own nodes and
    /// with its roles and kinds mapped, in one event. Each copied root keeps a pointer to the
    /// version.
    InsertRoute {
        /// The key every new key of the insertion derives from.
        insertion: InsertionKey,
        /// The route and one of its published versions.
        route: Lineage,
        /// The group, deliverable, or action the root goes under; none for the top level.
        #[serde(skip_serializing_if = "Option::is_none")]
        parent: Option<NodeKey>,
        /// The root's id (when the route has one root); the route root's own, suffixed when a sibling has it, if none.
        #[serde(skip_serializing_if = "Option::is_none")]
        root_id: Option<Slug>,
        /// The root's title (when the route has one root); the route root's own if none.
        #[serde(skip_serializing_if = "Option::is_none")]
        root_title: Option<Title>,
        /// What each route role becomes; a role not named takes the graph's role with its
        /// id and cardinality, else is added.
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
        roles: BTreeMap<RoleKey, RoleChoice>,
        /// What each route participation kind becomes, likewise.
        #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
        kinds: BTreeMap<KindKey, KindChoice>,
        /// Route nodes left out, each with its subtree.
        #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
        omit: BTreeSet<NodeKey>,
        /// The wiring: each edge joins one route node and one node of the graph.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        edges: Vec<InsertedEdge>,
    },

    // Journey state (B2, B5, B6, B10, D1, F1, F5, G1).
    /// Move a node, whatever it waits on: start, stop, complete (work and milestones),
    /// skip, reopen, or `mark_done` (a group only).
    Transition {
        /// The node.
        node: NodeKey,
        /// The transition.
        transition: Transition,
    },
    // PRD: B2.
    /// Answer or revise a decision. The rationale belongs to this answer alone: a
    /// revision that gives none leaves the decision without one.
    Answer {
        /// The decision.
        decision: NodeKey,
        /// The answer.
        value: AnswerValue,
        // PRD: B2.
        /// Why it was given: markdown, free text under the body limit.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rationale: Option<Markdown>,
    },
    // PRD: F1, F2.
    /// Edit a recorded start or finish date.
    SetRecordedDate {
        /// The node.
        node: NodeKey,
        /// Which date.
        end: RecordedEnd,
        /// The date.
        date: Date,
    },
    // PRD: E3.
    /// Fill a role without a filling decision.
    FillRole {
        /// The role.
        role: RoleKey,
        /// The identities.
        identities: IdentitySet,
    },
    /// Empty a directly filled role.
    ClearRoleFill {
        /// The role.
        role: RoleKey,
    },
    // PRD: F5.
    /// Pin a node's date.
    SetPin {
        /// The node.
        node: NodeKey,
        /// The day, or a moment on it with the deployment's offset.
        date: When,
    },
    // PRD: F5.
    /// Move a pin by a number of days.
    ShiftPin {
        /// The node.
        node: NodeKey,
        /// Days later (positive) or earlier (negative).
        offset_days: SignedDays,
    },
    // PRD: F5.
    /// Remove a pin.
    ClearPin {
        /// The node.
        node: NodeKey,
    },
    // PRD: B6.
    /// Snooze an actionable node, or a container (a group, or work with children) that has
    /// work left beneath it, which holds every descendant off the acting frontier.
    Snooze {
        /// The node.
        node: NodeKey,
        /// Until a date or another node is done: a person setting work aside, not the plan's own
        /// `not_before`. On a container it sets
        /// the whole subtree aside, still blocking and counting for priority; any transition
        /// on the container clears it.
        #[schemars(extend("x-sketch" = true))]
        until: SnoozeTarget,
    },
    // PRD: B6.
    /// Lift a snooze. A node held only through a container's snooze is refused, naming
    /// the container to unsnooze instead.
    Unsnooze {
        /// The node.
        node: NodeKey,
    },
    // PRD: B5, D1a, D4.
    /// Apply an override.
    ApplyOverride {
        /// The node.
        node: NodeKey,
        /// The override.
        #[serde(rename = "override")]
        applied: Override,
    },
    /// Remove an override.
    RemoveOverride {
        /// The node.
        node: NodeKey,
        /// Its kind.
        kind: OverrideKind,
    },
    // PRD: B10.
    /// Mark a placeholder atomic, or not.
    SetAtomic {
        /// The node.
        node: NodeKey,
        /// Atomic or not.
        atomic: bool,
    },
    // PRD: G5.
    /// Tick or untick one checklist item. Setting an item to the state it has changes
    /// nothing.
    SetTicked {
        /// The node.
        node: NodeKey,
        /// The item's id.
        item: Slug,
        /// Ticked or not.
        ticked: bool,
    },
    // PRD: G1.
    /// Add a note or link.
    AddAnnotation {
        /// What its author wrote.
        annotation: AnnotationBody,
    },
    /// Edit a note or link.
    EditAnnotation {
        /// What it should say.
        annotation: AnnotationBody,
    },
    /// Remove a note or link.
    RemoveAnnotation {
        /// The annotation.
        annotation: AttachmentKey,
    },

    // Identities (E6, H3).
    /// Create an identity; may ride in any patch.
    CreateIdentity {
        /// The identity, with its key.
        identity: Identity,
    },
    /// Change an identity's name or emails (deployment).
    EditIdentity {
        /// The identity as it should be.
        identity: Identity,
    },
    // PRD: E6.
    /// Merge identities into one that remains (deployment): every merged identity's emails
    /// move to the survivor and each merged key becomes an alias of it, all checked against one
    /// snapshot.
    MergeIdentities {
        /// The identity that remains.
        survivor: IdentityKey,
        /// The identities merged into it, whose keys become aliases; at least one, at most
        /// `identity_count_per_fill_max`.
        merged: IdentitySet,
        /// Every journey referencing the survivor or any merged identity, at the revision the
        /// merge was checked against; at most `journey_count_per_merge_max`.
        #[serde(deserialize_with = "merge_journeys")]
        #[schemars(extend("maxProperties" = crate::limits::JOURNEY_COUNT_PER_MERGE_MAX))]
        journeys: BTreeMap<JourneyId, Revision>,
    },
    // PRD: E6.
    /// Delete an identity nothing refers to (deployment): the identity, its emails, and
    /// every alias resolving to it. Rejected while any journey or route version
    /// refers to it or to one of its aliases; the commit rechecks that none does.
    DeleteIdentity {
        /// The identity.
        identity: IdentityKey,
    },

    // Hard deletion (A19), in the deployment's patch: one patch deletes every journey and
    // route it names, or none.
    // PRD: A19.
    /// Delete a journey and its events for good (deployment): the deployment log keeps who
    /// deleted it and when, and its id is never used again. Rejected when the journey is not
    /// at `revision`; the commit rechecks it.
    DeleteJourney {
        /// The journey.
        journey: JourneyId,
        /// The journey's revision, from `get_snapshot`.
        revision: Revision,
    },
    // PRD: A19.
    /// Delete a route with every version, and its events, for good
    /// (deployment): only while no journey's lineage names any of its versions. Its id is never used again. Rejected when the route is not at `revision`; the
    /// commit rechecks the revision and that nothing has started using it.
    DeleteRoute {
        /// The route. Delete the journeys using it in the same patch, or retire the route
        /// instead.
        #[schemars(extend("x-sketch" = true))]
        route: RouteId,
        /// The route's revision, as read.
        revision: Revision,
    },

    // Proposals (I6).
    /// Create the target proposal.
    CreateProposal {
        /// Its content.
        proposal: ProposalDraft,
    },
    /// Replace the target proposal's content.
    EditProposal {
        /// Its new content.
        proposal: ProposalDraft,
    },
    /// Add mutations to the end of the target proposal, which keeps its review items, title
    /// and description.
    ExtendProposal {
        /// The destination revision the proposal was drafted against, which these are
        /// drafted against too.
        destination_revision: Revision,
        /// The mutations to add, in order; none of them edits a proposal.
        mutations: BoundedVec<Mutation, MutationCountPerPatch>,
    },
    /// Apply a proposal to its destination: its mutations follow its own revision check.
    ApplyProposal {
        /// The proposal.
        proposal: ProposalId,
        /// The proposal revision the user reviewed.
        reviewed_revision: Revision,
    },
    /// Discard the target proposal.
    DiscardProposal {},
}
}

/// A merge's journeys as written: each once, at most `journey_count_per_merge_max`.
fn merge_journeys<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<BTreeMap<JourneyId, Revision>, D::Error> {
    crate::serde_util::unique_entries(
        deserializer,
        "a map from journey to its revision, each journey once",
        Some(crate::limits::Limit::JourneyCountPerMerge),
    )
}

// PRD: glossary, Structural change.
/// Structural or state.
#[derive(
    Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum ChangeClass {
    /// A change to what the graph is.
    Structural,
    /// A change to what has happened in it.
    State,
}

impl Mutation {
    // PRD: F5.
    /// The times of day this mutation sets: a pin, a date answer, or a snooze until a date,
    /// written with a time, and those of the mutations a proposal carries.
    #[must_use]
    pub fn moments(&self) -> Vec<When> {
        match self {
            Mutation::SetPin { date, .. }
            | Mutation::Answer {
                value: AnswerValue::Date(date),
                ..
            }
            | Mutation::Snooze {
                until: SnoozeTarget::Date(date),
                ..
            } => Some(*date)
                .filter(|when| when.is_moment())
                .into_iter()
                .collect(),
            Mutation::CreateProposal { proposal } | Mutation::EditProposal { proposal } => proposal
                .mutations
                .as_slice()
                .iter()
                .flat_map(Mutation::moments)
                .collect(),
            Mutation::ExtendProposal { mutations, .. } => mutations
                .as_slice()
                .iter()
                .flat_map(Mutation::moments)
                .collect(),
            _ => Vec::new(),
        }
    }

    /// The node this mutation adds, changes, or removes (the decision, for an answer); none
    /// for a mutation about an edge, a role, a kind, an annotation, or its domain.
    #[must_use]
    pub fn node(&self) -> Option<&NodeKey> {
        match self {
            Mutation::AddNode { node } | Mutation::ReplaceNode { node } => Some(&node.key),
            Mutation::RemoveNode { removal } => Some(&removal.node),
            Mutation::SetNodeField { node, .. }
            | Mutation::SetParticipation { node, .. }
            | Mutation::ClearParticipation { node, .. }
            | Mutation::AddResource { node, .. }
            | Mutation::EditResource { node, .. }
            | Mutation::RemoveResource { node, .. }
            | Mutation::Transition { node, .. }
            | Mutation::SetRecordedDate { node, .. }
            | Mutation::SetPin { node, .. }
            | Mutation::ShiftPin { node, .. }
            | Mutation::ClearPin { node }
            | Mutation::Snooze { node, .. }
            | Mutation::Unsnooze { node }
            | Mutation::ApplyOverride { node, .. }
            | Mutation::RemoveOverride { node, .. }
            | Mutation::SetAtomic { node, .. }
            | Mutation::SetTicked { node, .. }
            | Mutation::Answer { decision: node, .. } => Some(node),
            Mutation::CreateJourney { .. }
            | Mutation::EditJourney { .. }
            | Mutation::SetJourneyStatus { .. }
            | Mutation::CreateRoute { .. }
            | Mutation::EditRoute { .. }
            | Mutation::SetRouteRetired { .. }
            | Mutation::SaveAsRoute { .. }
            | Mutation::AddEdge { .. }
            | Mutation::RemoveEdge { .. }
            | Mutation::AddRole { .. }
            | Mutation::EditRole { .. }
            | Mutation::RemoveRole { .. }
            | Mutation::AddParticipationKind { .. }
            | Mutation::EditParticipationKind { .. }
            | Mutation::RemoveParticipationKind { .. }
            | Mutation::SetDefaultOwner { .. }
            | Mutation::InsertRoute { .. }
            | Mutation::FillRole { .. }
            | Mutation::ClearRoleFill { .. }
            | Mutation::AddAnnotation { .. }
            | Mutation::EditAnnotation { .. }
            | Mutation::RemoveAnnotation { .. }
            | Mutation::CreateIdentity { .. }
            | Mutation::EditIdentity { .. }
            | Mutation::MergeIdentities { .. }
            | Mutation::DeleteIdentity { .. }
            | Mutation::DeleteJourney { .. }
            | Mutation::DeleteRoute { .. }
            | Mutation::CreateProposal { .. }
            | Mutation::EditProposal { .. }
            | Mutation::ExtendProposal { .. }
            | Mutation::ApplyProposal { .. }
            | Mutation::DiscardProposal {} => None,
        }
    }

    /// Every node, role and participation kind key this mutation names: its subject, the ends
    /// of an edge, a parent, a condition, a rule, a participation, a placeholder, a removal's
    /// scope, an insertion's choices, and what a proposal's own mutations name. Free text names
    /// nothing, even when it quotes a key.
    #[must_use]
    // One arm per kind of mutation, so a new one has to say what it names.
    #[allow(clippy::too_many_lines)]
    pub fn names(&self) -> Named {
        let mut named = Named::default();
        named.nodes.extend(self.node().cloned());
        match self {
            Mutation::AddNode { node } | Mutation::ReplaceNode { node } => named.add_node(node),
            Mutation::SetNodeField { value, .. } => {
                named.extend(Named::of_value(value).unwrap_or_default());
            }
            Mutation::RemoveNode { removal } => {
                named.nodes.extend(removal.nodes().cloned());
                for edge in &removal.edges {
                    named.nodes.insert(edge.node.clone());
                    named.nodes.insert(edge.requires.clone());
                }
                for held in &removal.participations {
                    named.nodes.insert(held.node.clone());
                    named.kinds.insert(held.kind.clone());
                }
            }
            Mutation::AddEdge { edge } | Mutation::RemoveEdge { edge } => {
                named.nodes.insert(edge.node.clone());
                named.nodes.insert(edge.requires.clone());
            }
            Mutation::AddRole { role } | Mutation::EditRole { role } => {
                named.roles.insert(role.key.clone());
                named.roles.extend(role.includes.iter().cloned());
            }
            Mutation::RemoveRole { role }
            | Mutation::FillRole { role, .. }
            | Mutation::ClearRoleFill { role } => {
                named.roles.insert(role.clone());
            }
            Mutation::SetDefaultOwner { role } => named.roles.extend(role.iter().cloned()),
            Mutation::AddParticipationKind { kind } | Mutation::EditParticipationKind { kind } => {
                named.kinds.insert(kind.key.clone());
            }
            Mutation::RemoveParticipationKind { kind }
            | Mutation::ClearParticipation { kind, .. } => {
                named.kinds.insert(kind.clone());
            }
            Mutation::SetParticipation { kind, source, .. } => {
                named.kinds.insert(kind.clone());
                if let ParticipationSource::Role(role) = source {
                    named.roles.insert(role.clone());
                }
            }
            Mutation::AddResource { resource, .. } | Mutation::EditResource { resource, .. } => {
                named.add_resource(resource);
            }
            Mutation::InsertRoute {
                parent,
                roles,
                kinds,
                omit,
                edges,
                ..
            } => {
                named.nodes.extend(parent.iter().cloned());
                named.nodes.extend(omit.iter().cloned());
                for choice in roles {
                    named.roles.insert(choice.0.clone());
                    if let RoleChoice::Existing(role) = choice.1 {
                        named.roles.insert(role.clone());
                    }
                }
                for choice in kinds {
                    named.kinds.insert(choice.0.clone());
                    if let KindChoice::Existing(kind) = choice.1 {
                        named.kinds.insert(kind.clone());
                    }
                }
                for edge in edges {
                    for end in [&edge.node, &edge.requires] {
                        let (EdgeEnd::Route(node) | EdgeEnd::Host(node)) = end;
                        named.nodes.insert(node.clone());
                    }
                }
            }
            Mutation::Snooze {
                until: SnoozeTarget::Node(node),
                ..
            } => {
                named.nodes.insert(node.clone());
            }
            Mutation::AddAnnotation { annotation } | Mutation::EditAnnotation { annotation } => {
                named.nodes.extend(annotation.node.iter().cloned());
            }
            Mutation::CreateProposal { proposal } | Mutation::EditProposal { proposal } => {
                for inner in proposal.mutations.as_slice() {
                    named.extend(inner.names());
                }
            }
            Mutation::ExtendProposal { mutations, .. } => {
                for inner in mutations.as_slice() {
                    named.extend(inner.names());
                }
            }
            // A subject alone, or nothing a graph key names.
            Mutation::CreateJourney { .. }
            | Mutation::EditJourney { .. }
            | Mutation::SetJourneyStatus { .. }
            | Mutation::CreateRoute { .. }
            | Mutation::EditRoute { .. }
            | Mutation::SetRouteRetired { .. }
            | Mutation::SaveAsRoute { .. }
            | Mutation::RemoveResource { .. }
            | Mutation::Transition { .. }
            | Mutation::Answer { .. }
            | Mutation::SetRecordedDate { .. }
            | Mutation::SetPin { .. }
            | Mutation::ShiftPin { .. }
            | Mutation::ClearPin { .. }
            | Mutation::Snooze {
                until: SnoozeTarget::Date(_),
                ..
            }
            | Mutation::Unsnooze { .. }
            | Mutation::ApplyOverride { .. }
            | Mutation::RemoveOverride { .. }
            | Mutation::SetAtomic { .. }
            | Mutation::SetTicked { .. }
            | Mutation::RemoveAnnotation { .. }
            | Mutation::CreateIdentity { .. }
            | Mutation::EditIdentity { .. }
            | Mutation::MergeIdentities { .. }
            | Mutation::DeleteIdentity { .. }
            | Mutation::DeleteJourney { .. }
            | Mutation::DeleteRoute { .. }
            | Mutation::ApplyProposal { .. }
            | Mutation::DiscardProposal {} => {}
        }
        named
    }

    /// PRD glossary, Structural change: what this mutation is in a journey or the
    /// deployment. Every change to a route is structural.
    #[must_use]
    pub fn change_class(&self) -> ChangeClass {
        match self {
            Mutation::CreateJourney { .. }
            | Mutation::DeleteJourney { .. }
            | Mutation::DeleteRoute { .. }
            | Mutation::CreateRoute { .. }
            | Mutation::EditRoute { .. }
            | Mutation::SetRouteRetired { .. }
            | Mutation::SaveAsRoute { .. }
            | Mutation::AddNode { .. }
            | Mutation::ReplaceNode { .. }
            | Mutation::RemoveNode { .. }
            | Mutation::AddEdge { .. }
            | Mutation::RemoveEdge { .. }
            | Mutation::AddRole { .. }
            | Mutation::EditRole { .. }
            | Mutation::RemoveRole { .. }
            | Mutation::AddParticipationKind { .. }
            | Mutation::EditParticipationKind { .. }
            | Mutation::RemoveParticipationKind { .. }
            | Mutation::SetDefaultOwner { .. }
            | Mutation::AddResource { .. }
            | Mutation::EditResource { .. }
            | Mutation::RemoveResource { .. }
            | Mutation::InsertRoute { .. }
            | Mutation::MergeIdentities { .. }
            | Mutation::DeleteIdentity { .. }
            | Mutation::ApplyProposal { .. } => ChangeClass::Structural,
            Mutation::SetNodeField { value, .. } => match value.field() {
                // A journey weight override is state (B5); every other field is structure.
                NodeField::Weight => ChangeClass::State,
                _ => ChangeClass::Structural,
            },
            Mutation::EditJourney { .. }
            | Mutation::SetJourneyStatus { .. }
            | Mutation::SetParticipation { .. }
            | Mutation::ClearParticipation { .. }
            | Mutation::Transition { .. }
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
            | Mutation::RemoveAnnotation { .. }
            | Mutation::CreateIdentity { .. }
            | Mutation::EditIdentity { .. }
            | Mutation::CreateProposal { .. }
            | Mutation::EditProposal { .. }
            | Mutation::ExtendProposal { .. }
            | Mutation::DiscardProposal {} => ChangeClass::State,
        }
    }

    // PRD: glossary, Structural change.
    /// True for what happened in one journey, recorded there: a state change a journey patch
    /// takes (progress, answers, dates, snoozes, overrides, ticks, notes, who does a node,
    /// the journey's own name, owners and status, and a new identity an answer names). Not
    /// a node field, even a journey's weight, whose values are the structure's own; not an
    /// identity edit, which is the deployment's; and not a proposal's lifecycle.
    #[must_use]
    pub fn records_journey_state(&self) -> bool {
        self.change_class() == ChangeClass::State
            && !self.edits_a_proposal()
            && !matches!(
                self,
                Mutation::SetNodeField { .. } | Mutation::EditIdentity { .. }
            )
    }

    // PRD: A11.
    /// True for a mutation that edits a graph's structure: its nodes, edges, roles, kinds,
    /// default owner or resources. In a patch to a route it makes the patch publish the next
    /// version; a route's header edits (`edit_route`, `set_route_retired`) never do.
    #[must_use]
    pub fn edits_graph(&self) -> bool {
        matches!(
            self,
            Mutation::AddNode { .. }
                | Mutation::SetNodeField { .. }
                | Mutation::ReplaceNode { .. }
                | Mutation::RemoveNode { .. }
                | Mutation::AddEdge { .. }
                | Mutation::RemoveEdge { .. }
                | Mutation::AddRole { .. }
                | Mutation::EditRole { .. }
                | Mutation::RemoveRole { .. }
                | Mutation::AddParticipationKind { .. }
                | Mutation::EditParticipationKind { .. }
                | Mutation::RemoveParticipationKind { .. }
                | Mutation::SetDefaultOwner { .. }
                | Mutation::SetParticipation { .. }
                | Mutation::ClearParticipation { .. }
                | Mutation::AddResource { .. }
                | Mutation::EditResource { .. }
                | Mutation::RemoveResource { .. }
        )
    }

    /// True for the mutations that edit a proposal rather than a domain; a proposal's own
    /// content never holds them.
    #[must_use]
    pub fn edits_a_proposal(&self) -> bool {
        matches!(
            self,
            Mutation::CreateProposal { .. }
                | Mutation::EditProposal { .. }
                | Mutation::ExtendProposal { .. }
                | Mutation::ApplyProposal { .. }
                | Mutation::DiscardProposal {}
        )
    }
}

impl fmt::Display for ChangeClass {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            ChangeClass::Structural => "structural",
            ChangeClass::State => "state",
        })
    }
}
