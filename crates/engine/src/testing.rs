//! Property-test strategies for the engine (PRACTICES, Testing): generated journeys
//! within the limits and generated operation sequences, with generic content only. An
//! [`Op`] carries indices, resolved against the records as they are when it applies, so a
//! generated sequence stays meaningful as the graph changes (nodes added and removed).
#![allow(clippy::missing_panics_doc)]

pub mod generated;

use std::collections::BTreeSet;

use proptest::prelude::*;

use cairn_schema::{
    Actor, JourneyId, Mutation, Mutations, NodeKey, NodeKind, Patch, PatchId, PatchTarget,
    Transition, from_yaml,
};

use crate::pipeline::{ApplyInputs, apply};
use crate::records::Records;
use crate::transition::Move;

/// The journey generated graphs build.
#[must_use]
pub fn journey_id() -> JourneyId {
    parse("j_generated")
}

fn parse<T: std::str::FromStr>(text: &str) -> T
where
    T::Err: std::fmt::Debug,
{
    match text.parse() {
        Ok(value) => value,
        Err(error) => panic!("{text:?} does not parse: {error:?}"),
    }
}

/// The clock and actor generated operations apply with.
#[must_use]
pub fn fixed_inputs() -> ApplyInputs {
    ApplyInputs {
        today: parse("2026-10-06"),
        at: parse("2026-10-06T12:00:00Z"),
        actor: Actor {
            user: parse("u_generated"),
            agent: None,
        },
        note: None,
    }
}

/// Derive inputs at the fixed clock, over `deployment`, with the PRD's rank constants.
#[must_use]
pub fn derive_inputs(deployment: cairn_schema::Deployment) -> cairn_schema::DeriveInputs {
    cairn_schema::DeriveInputs {
        today: parse("2026-10-06"),
        now: parse("2026-10-06T12:00:00Z"),
        timezone: parse("UTC"),
        viewer: BTreeSet::new(),
        deployment,
    }
}

/// Runs `patch`'s mutations over `records` as [`apply`] does, without the validation that
/// follows, and returns the operations its node removals spent, the removal index's
/// building included (A18): the removal cost test budgets it.
///
/// # Panics
///
/// When a mutation is rejected.
#[must_use]
pub fn removal_operation_count(records: &Records, patch: &Patch) -> u64 {
    let inputs = fixed_inputs();
    let mut session = crate::mutate::Session::new(patch, &inputs, records.clone());
    for (ordinal, mutation) in patch.mutations.as_slice().iter().enumerate() {
        session.ordinal = u32::try_from(ordinal).unwrap_or(u32::MAX);
        crate::mutate::apply(&mut session, mutation, &mut Vec::new());
    }
    assert!(session.violations.is_empty(), "{:#?}", session.violations);
    session.removal_operations
}

/// Folds `mutations` as [`crate::fold`] does and returns how many are left, the operations it
/// spent over all passes (mutations taken, reads of what a mutation names, drafted nodes a
/// removal visits), and the passes it made. The fold cost test budgets them.
#[must_use]
pub fn fold_operation_count(mutations: &[cairn_schema::Mutation]) -> (usize, u64, u64) {
    let (folded, _, cost) = crate::proposal::fold_counted(mutations, &[], &crate::Taken::default());
    (folded.len(), cost.operations, cost.passes)
}

/// Why a draft is refused: each violation's code and what it is about.
pub type Reasons = BTreeSet<(cairn_schema::ViolationCode, Option<cairn_schema::Subject>)>;

/// The graph a draft leaves its destination, or why it is refused.
pub type Outcome = Result<cairn_schema::Graph, Reasons>;

/// What `draft` makes of `destination` in `records` as written and as `folded`: the graph
/// each leaves, or the reasons each is refused. An empty list leaves the destination as it
/// stands. Keys the draft adds and the folded list does not are left out of the written
/// outcome's retired keys: folding drops the pair, so such a key never reaches the
/// destination.
///
/// # Panics
///
/// When `destination` is the deployment, `draft` is empty or longer than a patch may be, or
/// a patch is stale (none is: it is built at the destination's revision).
pub fn fold_outcomes(
    records: &Records,
    destination: &cairn_schema::Domain,
    draft: &[Mutation],
    folded: &[Mutation],
) -> (Outcome, Outcome) {
    use cairn_schema::{Domain, Rejection};

    let target = match destination {
        Domain::Journey(id) => PatchTarget::Journey(id.clone()),
        Domain::Route(id) => PatchTarget::Route(id.clone()),
        Domain::Deployment => panic!("a proposal's destination is a journey or route"),
    };
    let graph_of = |records: &Records| {
        match destination {
            Domain::Journey(id) => records
                .journeys
                .get(id)
                .map(|journey| journey.graph.clone()),
            Domain::Route(id) => records
                .routes
                .get(id)
                .and_then(|route| route.draft.as_ref())
                .map(|draft| draft.graph.clone()),
            Domain::Deployment => None,
        }
        .unwrap_or_else(|| panic!("the destination has a graph"))
    };
    let run = |list: &[Mutation]| -> Outcome {
        if list.is_empty() {
            return Ok(graph_of(records));
        }
        let patch = Patch {
            id: parse::<PatchId>("p_generated"),
            base_revision: records.revision(destination),
            target: target.clone(),
            deployment_revision: None,
            mutations: Mutations::new(list.to_vec()).unwrap_or_else(|error| panic!("{error}")),
        };
        match apply(records, &patch, &fixed_inputs()) {
            Ok(applied) => Ok(graph_of(applied.records())),
            Err(Rejection::Invalid { violations }) => Err(violations
                .as_slice()
                .iter()
                .map(|violation| (violation.code, violation.at.subject.clone()))
                .collect()),
            Err(other) => panic!("a patch at the current revision is never stale: {other:?}"),
        }
    };
    let (mut written, saved) = (run(draft), run(folded));
    if let Ok(graph) = &mut written {
        forget_cancelled_keys(graph, draft, folded);
    }
    (written, saved)
}

/// Takes from `graph`'s retired keys the ones `draft` adds that `folded` does not.
fn forget_cancelled_keys(graph: &mut cairn_schema::Graph, draft: &[Mutation], folded: &[Mutation]) {
    let added = |list: &[Mutation]| -> BTreeSet<String> {
        list.iter()
            .filter_map(|mutation| match mutation {
                Mutation::AddNode { node } => Some(node.key.to_string()),
                Mutation::AddRole { role } => Some(role.key.to_string()),
                Mutation::AddParticipationKind { kind } => Some(kind.key.to_string()),
                _ => None,
            })
            .collect()
    };
    let (before, after) = (added(draft), added(folded));
    let gone: BTreeSet<&String> = before.difference(&after).collect();
    graph
        .retired_keys
        .nodes
        .retain(|key| !gone.contains(&key.to_string()));
    graph
        .retired_keys
        .roles
        .retain(|key| !gone.contains(&key.to_string()));
    graph
        .retired_keys
        .kinds
        .retain(|key| !gone.contains(&key.to_string()));
}

/// One generated operation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Op {
    /// Add a node of `kind` under node `parent` (a root when the graph is empty or the parent
    /// cannot hold children).
    AddChild {
        /// The parent, by index.
        parent: u16,
        /// The kind.
        kind: NodeKind,
    },
    /// Make node `node` require node `requires`.
    AddEdge {
        /// The dependent, by index.
        node: u16,
        /// The requirement, by index.
        requires: u16,
    },
    /// Answer decision `node` (or whatever node the index lands on) yes or no.
    Answer {
        /// The node, by index.
        node: u16,
        /// The answer.
        yes: bool,
    },
    /// Move node `node` by `step`.
    Transition {
        /// The node, by index.
        node: u16,
        /// The transition.
        step: Move,
    },
    /// Pin node `node` `day` days into October 2026.
    Pin {
        /// The node, by index.
        node: u16,
        /// The day of the month, from 0.
        day: u8,
    },
    /// Snooze node `node` until node `until`.
    Snooze {
        /// The node, by index.
        node: u16,
        /// The node it waits on, by index.
        until: u16,
    },
    /// Link an artifact to node `node`.
    Artifact {
        /// The node, by index.
        node: u16,
    },
    /// Tick or untick item `item` (from 0, wrapping) of node `node`'s checklist.
    Tick {
        /// The node, by index.
        node: u16,
        /// The item, by position.
        item: u8,
        /// Ticked or not.
        ticked: bool,
    },
    /// Give node `node` a checklist of `count` items (wrapping at 4), replacing its list.
    Checklist {
        /// The node, by index.
        node: u16,
        /// How many items.
        count: u8,
    },
    /// Move node `node` under node `parent`.
    Move {
        /// The node, by index.
        node: u16,
        /// The new parent, by index.
        parent: u16,
    },
    /// Remove node `node`, naming everything its removal reaches.
    Remove {
        /// The node, by index.
        node: u16,
    },
}

/// One generated operation.
pub fn arb_ops() -> impl Strategy<Value = Op> {
    let kind = prop_oneof![
        Just(NodeKind::Decision),
        Just(NodeKind::Deliverable),
        Just(NodeKind::Action),
        Just(NodeKind::Milestone),
        Just(NodeKind::Group),
    ];
    let step = prop::sample::select(Move::ALL.to_vec());
    prop_oneof![
        3 => (any::<u16>(), kind).prop_map(|(parent, kind)| Op::AddChild { parent, kind }),
        2 => (any::<u16>(), any::<u16>()).prop_map(|(node, requires)| Op::AddEdge { node, requires }),
        2 => (any::<u16>(), any::<bool>()).prop_map(|(node, yes)| Op::Answer { node, yes }),
        3 => (any::<u16>(), step).prop_map(|(node, step)| Op::Transition { node, step }),
        1 => (any::<u16>(), 0..30_u8).prop_map(|(node, day)| Op::Pin { node, day }),
        1 => (any::<u16>(), any::<u16>()).prop_map(|(node, until)| Op::Snooze { node, until }),
        1 => any::<u16>().prop_map(|node| Op::Artifact { node }),
        1 => (any::<u16>(), any::<u8>(), any::<bool>()).prop_map(|(node, item, ticked)| Op::Tick { node, item, ticked }),
        1 => (any::<u16>(), any::<u8>()).prop_map(|(node, count)| Op::Checklist { node, count }),
        1 => any::<u16>().prop_map(|node| Op::Remove { node }),
    ]
}

/// A generated journey: created empty, then grown by up to 48 generated additions, each
/// accepted by apply (so every generated graph holds every invariant).
pub fn arb_graph() -> impl Strategy<Value = Records> {
    let additions = prop::collection::vec(arb_ops(), 0..48);
    additions.prop_map(|ops| {
        let mut records = Records::default();
        let created = patch(&records, vec![create()]);
        records = match apply(&records, &created, &fixed_inputs()) {
            Ok(applied) => applied.records().clone(),
            Err(rejection) => panic!("an empty journey is always created: {rejection:#?}"),
        };
        for op in ops
            .into_iter()
            .filter(|op| matches!(op, Op::AddChild { .. } | Op::AddEdge { .. }))
        {
            if let Ok(applied) = apply(&records, &op.resolve(&records), &fixed_inputs()) {
                records = applied.records().clone();
            }
        }
        records
    })
}

fn create() -> Mutation {
    from_yaml("op: create_journey\nname: Generated\n").unwrap_or_else(|error| panic!("{error}"))
}

fn patch(records: &Records, mutations: Vec<Mutation>) -> Patch {
    let journey = journey_id();
    Patch {
        id: parse::<PatchId>("p_generated"),
        base_revision: records.revision(&cairn_schema::Domain::Journey(journey.clone())),
        target: PatchTarget::Journey(journey),
        deployment_revision: None,
        mutations: Mutations::new(mutations).unwrap_or_else(|error| panic!("{error}")),
    }
}

/// The most operations one generated patch holds.
pub const PATCH_OP_COUNT_MAX: usize = 6;

/// The operations of one generated patch: 1 to [`PATCH_OP_COUNT_MAX`], applied together, so
/// a later mutation meets what an earlier one in the same patch did (J2, A17).
pub fn arb_patch() -> impl Strategy<Value = Vec<Op>> {
    prop::collection::vec(arb_ops(), 1..=PATCH_OP_COUNT_MAX)
}

/// The operations of one generated structural patch: 2 to 12 node additions, edges, notes,
/// moves, and removals, removal-heavy, so a removal often meets what earlier mutations in its patch
/// added, moved under, or linked to the node it removes (A18).
pub fn arb_structure_patch() -> impl Strategy<Value = Vec<Op>> {
    let kind = prop_oneof![
        Just(NodeKind::Action),
        Just(NodeKind::Deliverable),
        Just(NodeKind::Group),
    ];
    let op = prop_oneof![
        3 => (any::<u16>(), kind).prop_map(|(parent, kind)| Op::AddChild { parent, kind }),
        2 => (any::<u16>(), any::<u16>()).prop_map(|(node, requires)| Op::AddEdge { node, requires }),
        1 => any::<u16>().prop_map(|node| Op::Artifact { node }),
        1 => (any::<u16>(), any::<u16>()).prop_map(|(node, parent)| Op::Move { node, parent }),
        3 => any::<u16>().prop_map(|node| Op::Remove { node }),
    ];
    prop::collection::vec(op, 2..=12)
}

/// The one patch `ops` make against the records as they are now. Each operation resolves
/// against the records the ones before it leave, found by applying each alone to a scratch
/// copy; one that copy rejects leaves it as it was, so the operations after it resolve as
/// if it were not there (the patch holding it is then most likely rejected, as generated
/// single operations often are).
///
/// # Panics
///
/// When `ops` is empty or longer than a patch may be.
#[must_use]
pub fn resolve_patch(ops: &[Op], records: &Records) -> Patch {
    resolve_in_sequence(ops, records).0
}

/// [`resolve_patch`], with the records the operations leave when each, applied alone in
/// turn, is accepted; none when one is rejected.
///
/// # Panics
///
/// When `ops` is empty or longer than a patch may be.
#[must_use]
pub fn resolve_in_sequence(ops: &[Op], records: &Records) -> (Patch, Option<Records>) {
    assert!(!ops.is_empty(), "a patch holds at least one mutation");
    let mut scratch = records.clone();
    let mut every_accepted = true;
    let mut mutations = Vec::with_capacity(ops.len());
    for op in ops {
        let mutation = op.mutation(&scratch);
        let alone = patch(&scratch, vec![mutation.clone()]);
        match apply(&scratch, &alone, &fixed_inputs()) {
            Ok(applied) => scratch = applied.records().clone(),
            Err(_) => every_accepted = false,
        }
        mutations.push(mutation);
    }
    (patch(records, mutations), every_accepted.then_some(scratch))
}

impl Op {
    /// The patch this operation makes against the records as they are now.
    #[must_use]
    pub fn resolve(&self, records: &Records) -> Patch {
        patch(records, vec![self.mutation(records)])
    }

    /// The mutation this operation makes against the records as they are now.
    fn mutation(&self, records: &Records) -> Mutation {
        let empty = cairn_schema::Graph::default();
        let graph = records
            .journeys
            .get(&journey_id())
            .map_or(&empty, |journey| &journey.graph);
        let keys: Vec<&NodeKey> = graph.nodes.as_map().keys().collect();
        let pick = |index: u16| -> Option<&NodeKey> {
            let count = keys.len();
            (count > 0)
                .then(|| keys.get(usize::from(index) % count).copied())
                .flatten()
        };
        let fresh = graph.nodes.len() + graph.retired_keys.nodes.len() + 1;
        match (self, pick(0)) {
            (Op::AddChild { parent, kind }, _) => add_child(graph, pick(*parent), *kind, fresh),
            (
                Op::AddEdge { .. }
                | Op::Answer { .. }
                | Op::Transition { .. }
                | Op::Pin { .. }
                | Op::Snooze { .. }
                | Op::Artifact { .. }
                | Op::Tick { .. }
                | Op::Checklist { .. }
                | Op::Move { .. }
                | Op::Remove { .. },
                None,
            ) => add_child(graph, None, NodeKind::Action, fresh),
            (Op::AddEdge { node, requires }, Some(_)) => yaml(&format!(
                "op: add_edge\nedge: {{node: {}, requires: {}}}\n",
                key_text(pick(*node)),
                key_text(pick(*requires))
            )),
            (Op::Answer { node, yes }, Some(_)) => yaml(&format!(
                "op: answer\ndecision: {}\nvalue: {{boolean: {yes}}}\n",
                key_text(pick(*node))
            )),
            (Op::Transition { node, step }, Some(_)) => transition(key_text(pick(*node)), *step),
            (Op::Pin { node, day }, Some(_)) => yaml(&format!(
                "op: set_pin\nnode: {}\ndate: \"2026-10-{:02}\"\n",
                key_text(pick(*node)),
                day % 28 + 1
            )),
            (Op::Snooze { node, until }, Some(_)) => yaml(&format!(
                "op: snooze\nnode: {}\nuntil: {{node: {}}}\n",
                key_text(pick(*node)),
                key_text(pick(*until))
            )),
            (Op::Artifact { node }, Some(_)) => yaml(&format!(
                "op: add_annotation\nannotation: {{key: a_g{fresh}, node: {}, artifact: \"https://example.org/{fresh}\"}}\n",
                key_text(pick(*node))
            )),
            (Op::Tick { node, item, ticked }, Some(_)) => tick(graph, pick(*node), *item, *ticked),
            (Op::Checklist { node, count }, Some(_)) => yaml(&format!(
                "op: set_node_field\nnode: {}\nvalue: {{checklist: {}}}\n",
                key_text(pick(*node)),
                checklist_text(*count)
            )),
            (Op::Move { node, parent }, Some(_)) => yaml(&format!(
                "op: set_node_field\nnode: {}\nvalue: {{parent: {}}}\n",
                key_text(pick(*node)),
                key_text(pick(*parent))
            )),
            (Op::Remove { node }, Some(key)) => removal(graph, pick(*node).unwrap_or(key)),
        }
    }
}

/// Ticks or unticks one of the node's checklist items, picked by `item`; `i0` when it has none.
fn tick(graph: &cairn_schema::Graph, node: Option<&NodeKey>, item: u8, ticked: bool) -> Mutation {
    let items: Vec<String> = node
        .and_then(|key| graph.nodes.get(key))
        .and_then(|found| found.payload.checklist())
        .map_or_default(|list| list.ids().map(ToString::to_string).collect());
    let id = items
        .get(usize::from(item) % items.len().max(1))
        .map_or("i0", String::as_str);
    let key = key_text(node);
    yaml(&format!(
        "op: set_ticked\nnode: {key}\nitem: {id}\nticked: {ticked}\n"
    ))
}

fn yaml(text: &str) -> Mutation {
    from_yaml(text).unwrap_or_else(|error| panic!("{error}\n{text}"))
}

fn key_text(key: Option<&NodeKey>) -> &str {
    key.map_or("n_missing", NodeKey::as_str)
}

/// A checklist of `count % 4` items, `i0` upward, as flow YAML.
fn checklist_text(count: u8) -> String {
    let items: Vec<String> = (0..count % 4)
        .map(|index| format!("{{id: i{index}, title: Item {index}}}"))
        .collect();
    format!("[{}]", items.join(", "))
}

fn add_child(
    graph: &cairn_schema::Graph,
    parent: Option<&NodeKey>,
    kind: NodeKind,
    fresh: usize,
) -> Mutation {
    let parent = parent
        .filter(|parent| {
            graph
                .nodes
                .get(parent)
                .is_some_and(|node| !node.kind().is_leaf())
        })
        .map_or_default(|parent| format!("\n  parent: {parent}"));
    let decision = match kind {
        NodeKind::Decision => "\n  prompt: Yes?\n  answer_type: boolean".to_owned(),
        // G5: some work carries a checklist, and some of it requires the checklist.
        NodeKind::Deliverable | NodeKind::Action if fresh.is_multiple_of(3) => format!(
            "\n  checklist: {}\n  requires_checklist: {}",
            checklist_text(u8::try_from(fresh % 4 + 1).unwrap_or(1)),
            fresh.is_multiple_of(2)
        ),
        NodeKind::Deliverable | NodeKind::Action | NodeKind::Milestone | NodeKind::Group => {
            String::new()
        }
    };
    yaml(&format!(
        "op: add_node\nnode:\n  key: n_g{fresh}\n  id: g{fresh}\n  kind: {}\n  title: Generated {fresh}{parent}{decision}\n",
        kind.name()
    ))
}

fn transition(node: &str, step: Move) -> Mutation {
    let transition = match step {
        Move::Start => Transition::Start,
        Move::Stop => Transition::Stop,
        Move::Complete => Transition::Complete,
        Move::Skip => Transition::Skip {
            reason: parse("Generated."),
        },
        Move::MarkDone => Transition::MarkDone {
            reason: parse("Generated."),
        },
        Move::Reopen => Transition::Reopen,
        Move::Answer => {
            return yaml(&format!(
                "op: answer\ndecision: {node}\nvalue: {{boolean: true}}\n"
            ));
        }
    };
    Mutation::Transition {
        node: parse(node),
        transition,
    }
}

/// A removal naming everything the node's removal reaches (A18), so it is accepted unless
/// something else forbids it.
fn removal(graph: &cairn_schema::Graph, node: &NodeKey) -> Mutation {
    Mutation::RemoveNode {
        removal: crate::edit::full_removal(graph, node),
    }
}

/// How many keys a generated draft reuses: few, so later changes meet earlier additions.
const FOLD_SLOTS: u8 = 5;

/// The key of a generated slot: odd slots carry a hyphen, which the key grammar allows.
fn slot_key(prefix: &str, slot: u8) -> String {
    let slot = slot % FOLD_SLOTS;
    if slot % 2 == 1 {
        format!("{prefix}_f-{slot}")
    } else {
        format!("{prefix}_f{slot}")
    }
}

/// One generated step of a proposal-shaped draft: additions under a few reused keys, and the
/// changes, moves, re-wirings and removals that meet them, mixed with changes to the graph's own
/// nodes and with state moves.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FoldOp {
    /// Add a node of `kind` (from 0) under slot `parent`, or at the top.
    Add {
        /// The slot.
        slot: u8,
        /// The parent slot.
        parent: Option<u8>,
        /// The kind.
        kind: u8,
    },
    /// Retitle a slot's node.
    Title {
        /// The slot.
        slot: u8,
        /// A number in the new title.
        n: u8,
    },
    /// Rename a slot's node (its id).
    Rename {
        /// The slot.
        slot: u8,
        /// A number in the new id.
        n: u8,
    },
    /// Move a slot's node under another slot, or to the top.
    Reparent {
        /// The slot.
        slot: u8,
        /// The new parent slot.
        parent: Option<u8>,
    },
    /// Replace a slot's node whole, as a node of `kind`.
    Replace {
        /// The slot.
        slot: u8,
        /// The kind.
        kind: u8,
        /// A number in the title.
        n: u8,
    },
    /// Make one slot require another.
    Wire {
        /// The dependent.
        slot: u8,
        /// The requirement.
        requires: u8,
    },
    /// Stop one slot requiring another.
    Unwire {
        /// The dependent.
        slot: u8,
        /// The requirement.
        requires: u8,
    },
    /// Give a slot's node resource `which`.
    Resource {
        /// The slot.
        slot: u8,
        /// The resource.
        which: u8,
    },
    /// Edit a slot's resource `which`.
    EditResource {
        /// The slot.
        slot: u8,
        /// The resource.
        which: u8,
    },
    /// Remove a slot's resource `which`.
    DropResource {
        /// The slot.
        slot: u8,
        /// The resource.
        which: u8,
    },
    /// Add role `slot`.
    Role {
        /// The role.
        slot: u8,
    },
    /// Rename role `slot`.
    EditRole {
        /// The role.
        slot: u8,
        /// A number in the new id.
        n: u8,
    },
    /// Remove role `slot`.
    DropRole {
        /// The role.
        slot: u8,
    },
    /// Declare participation kind `slot`.
    Kind {
        /// The kind.
        slot: u8,
    },
    /// Rename participation kind `slot`.
    EditKind {
        /// The kind.
        slot: u8,
        /// A number in the new id.
        n: u8,
    },
    /// Remove participation kind `slot`.
    DropKind {
        /// The kind.
        slot: u8,
    },
    /// Give a slot's node participation of the owner kind, filled by role `role`.
    Participate {
        /// The slot.
        slot: u8,
        /// The role.
        role: u8,
    },
    /// Remove a slot's participation of the owner kind.
    Unparticipate {
        /// The slot.
        slot: u8,
    },
    /// Remove a slot's node, naming everything its removal reaches.
    Remove {
        /// The slot.
        slot: u8,
    },
    /// Retitle a node the graph already has, by index.
    Existing {
        /// The node.
        node: u16,
        /// A number in the new title.
        n: u8,
    },
    /// Add resource `which` to a node the graph already has, by index.
    ExistingResource {
        /// The node.
        node: u16,
        /// The resource.
        which: u8,
    },
    /// Edit resource `which` of a node the graph already has.
    EditExistingResource {
        /// The node.
        node: u16,
        /// The resource.
        which: u8,
    },
    /// Remove resource `which` of a node the graph already has.
    DropExistingResource {
        /// The node.
        node: u16,
        /// The resource.
        which: u8,
    },
    /// Make a node the graph already has require another it has, by index.
    WireExisting {
        /// The dependent.
        node: u16,
        /// The requirement.
        requires: u16,
    },
    /// Take that requirement away again.
    UnwireExisting {
        /// The dependent.
        node: u16,
        /// The requirement.
        requires: u16,
    },
    /// Set the journey's status: 0 active, 1 completed, anything else archived.
    Status {
        /// The status.
        to: u8,
    },
    /// A route's lifecycle change aimed at the journey, which refuses it: 0 open a draft, 1
    /// discard it, 2 publish it, anything else create a route.
    RouteLifecycle {
        /// Which change.
        which: u8,
    },
    /// Add a node under the key of one the graph already has, by index.
    AddExisting {
        /// The node.
        node: u16,
    },
    /// Remove a node the graph already has, naming everything its removal reaches.
    RemoveExisting {
        /// The node.
        node: u16,
    },
    /// The mutation `back` steps before this one, again (wrapping): repeated edges,
    /// resources and status moves, which a fold must not mistake for new work.
    Again {
        /// How many steps back.
        back: u8,
    },
    /// An operation of the ordinary generator: state moves and the like.
    Other(Op),
}

/// One generated step of a proposal-shaped draft.
pub fn arb_fold_ops() -> impl Strategy<Value = FoldOp> {
    let slot = || 0..FOLD_SLOTS;
    let parent = || prop::option::of(0..FOLD_SLOTS);
    prop_oneof![
        6 => (slot(), parent(), 0..3_u8).prop_map(|(slot, parent, kind)| FoldOp::Add { slot, parent, kind }),
        3 => (slot(), any::<u8>()).prop_map(|(slot, n)| FoldOp::Title { slot, n }),
        2 => (slot(), any::<u8>()).prop_map(|(slot, n)| FoldOp::Rename { slot, n }),
        3 => (slot(), parent()).prop_map(|(slot, parent)| FoldOp::Reparent { slot, parent }),
        2 => (slot(), 0..3_u8, any::<u8>()).prop_map(|(slot, kind, n)| FoldOp::Replace { slot, kind, n }),
        4 => (slot(), slot()).prop_map(|(slot, requires)| FoldOp::Wire { slot, requires }),
        2 => (slot(), slot()).prop_map(|(slot, requires)| FoldOp::Unwire { slot, requires }),
        2 => (slot(), 0..3_u8).prop_map(|(slot, which)| FoldOp::Resource { slot, which }),
        1 => (slot(), 0..3_u8).prop_map(|(slot, which)| FoldOp::EditResource { slot, which }),
        1 => (slot(), 0..3_u8).prop_map(|(slot, which)| FoldOp::DropResource { slot, which }),
        1 => slot().prop_map(|slot| FoldOp::Role { slot }),
        1 => (slot(), any::<u8>()).prop_map(|(slot, n)| FoldOp::EditRole { slot, n }),
        1 => slot().prop_map(|slot| FoldOp::DropRole { slot }),
        1 => slot().prop_map(|slot| FoldOp::Kind { slot }),
        1 => (slot(), any::<u8>()).prop_map(|(slot, n)| FoldOp::EditKind { slot, n }),
        1 => slot().prop_map(|slot| FoldOp::DropKind { slot }),
        1 => (slot(), slot()).prop_map(|(slot, role)| FoldOp::Participate { slot, role }),
        1 => slot().prop_map(|slot| FoldOp::Unparticipate { slot }),
        4 => slot().prop_map(|slot| FoldOp::Remove { slot }),
        2 => (any::<u16>(), any::<u8>()).prop_map(|(node, n)| FoldOp::Existing { node, n }),
        2 => (any::<u16>(), 0..2_u8).prop_map(|(node, which)| FoldOp::ExistingResource { node, which }),
        2 => (any::<u16>(), 0..2_u8).prop_map(|(node, which)| FoldOp::EditExistingResource { node, which }),
        1 => (any::<u16>(), 0..2_u8).prop_map(|(node, which)| FoldOp::DropExistingResource { node, which }),
        2 => (any::<u16>(), any::<u16>()).prop_map(|(node, requires)| FoldOp::WireExisting { node, requires }),
        2 => (any::<u16>(), any::<u16>()).prop_map(|(node, requires)| FoldOp::UnwireExisting { node, requires }),
        1 => any::<u8>().prop_map(|to| FoldOp::Status { to }),
        1 => any::<u8>().prop_map(|which| FoldOp::RouteLifecycle { which }),
        1 => any::<u16>().prop_map(|node| FoldOp::AddExisting { node }),
        1 => any::<u16>().prop_map(|node| FoldOp::RemoveExisting { node }),
        3 => any::<u8>().prop_map(|back| FoldOp::Again { back }),
        1 => arb_ops().prop_map(FoldOp::Other),
    ]
}

/// The mutations `ops` make against `records`, in order, as a proposal's draft holds them. Each
/// resolves against the records the ones before it leave when applied alone, so a removal
/// names what the earlier steps built; one the scratch copy rejects leaves it as it was.
#[must_use]
pub fn resolve_fold(ops: &[FoldOp], records: &Records) -> Vec<Mutation> {
    let mut scratch = records.clone();
    let mut mutations: Vec<Mutation> = Vec::with_capacity(ops.len());
    for op in ops {
        let earlier = match op {
            FoldOp::Again { back } if !mutations.is_empty() => mutations
                .get(mutations.len() - 1 - usize::from(*back) % mutations.len())
                .cloned(),
            _ => None,
        };
        let mutation = earlier.unwrap_or_else(|| op.mutation(&scratch));
        let alone = patch(&scratch, vec![mutation.clone()]);
        if let Ok(applied) = apply(&scratch, &alone, &fixed_inputs()) {
            scratch = applied.records().clone();
        }
        mutations.push(mutation);
    }
    mutations
}

impl FoldOp {
    /// The mutation of a step that adds, removes or wires a node under the key of one the graph holds, or moves the journey's status.
    fn whole_existing(&self, graph: Option<&cairn_schema::Graph>) -> Mutation {
        match self {
            FoldOp::Existing { node, n } => existing(graph, *node, *n),
            FoldOp::AddExisting { node } => yaml(&format!(
                "op: add_node\nnode:\n  key: {}\n  id: again\n  kind: action\n  title: Again\n",
                existing_key(graph, *node)
            )),
            FoldOp::RemoveExisting { node } => {
                let key: NodeKey = parse(&existing_key(graph, *node));
                match graph {
                    Some(graph) if graph.nodes.get(&key).is_some() => removal(graph, &key),
                    _ => yaml("op: remove_node\nremoval: {node: n_missing}\n"),
                }
            }
            FoldOp::WireExisting { node, requires } | FoldOp::UnwireExisting { node, requires } => {
                let op = if matches!(self, FoldOp::WireExisting { .. }) {
                    "add_edge"
                } else {
                    "remove_edge"
                };
                yaml(&format!(
                    "op: {op}\nedge: {{node: {}, requires: {}}}\n",
                    existing_key(graph, *node),
                    existing_key(graph, *requires)
                ))
            }
            FoldOp::RouteLifecycle { which } => yaml(match which % 4 {
                0 => "op: open_draft\nsource: edit\n",
                1 => "op: discard_draft\n",
                2 => "op: publish_draft\n",
                _ => "op: create_route\nname: Route\n",
            }),
            FoldOp::Status { to } => yaml(&format!(
                "op: set_journey_status\nstatus: {}\n",
                match to % 3 {
                    0 => "active",
                    1 => "completed",
                    _ => "archived",
                }
            )),
            other => unreachable!("{other:?} is not a step on an existing node"),
        }
    }

    /// The mutation of a step that adds, edits or removes a resource of a node the graph holds.
    fn on_existing(&self, graph: Option<&cairn_schema::Graph>) -> Mutation {
        let (FoldOp::ExistingResource { node, which }
        | FoldOp::EditExistingResource { node, which }
        | FoldOp::DropExistingResource { node, which }) = self
        else {
            unreachable!("{self:?} is not a step on an existing node's resources")
        };
        let key = existing_key(graph, *node);
        let resource = format!("{{key: a_e{which}, title: R, tip: Tip {which}}}");
        yaml(&match self {
            FoldOp::ExistingResource { .. } => {
                format!("op: add_resource\nnode: {key}\nresource: {resource}\n")
            }
            FoldOp::EditExistingResource { .. } => {
                format!("op: edit_resource\nnode: {key}\nresource: {resource}\n")
            }
            _ => format!("op: remove_resource\nnode: {key}\nresource: a_e{which}\n"),
        })
    }

    /// The mutation of a step that changes a node the draft added.
    fn edited(&self) -> Mutation {
        let node = |slot: u8| slot_key("n", slot);
        let kind = |kind: u8| match kind % 3 {
            0 => "action",
            1 => "group",
            _ => "deliverable",
        };
        match self {
            FoldOp::Title { slot, n } => yaml(&format!(
                "op: set_node_field\nnode: {}\nvalue: {{title: Titled {n}}}\n",
                node(*slot)
            )),
            FoldOp::Rename { slot, n } => yaml(&format!(
                "op: set_node_field\nnode: {}\nvalue: {{id: g{}x{}}}\n",
                node(*slot),
                slot % FOLD_SLOTS,
                n % 2
            )),
            FoldOp::Reparent {
                slot,
                parent: under,
            } => yaml(&format!(
                "op: set_node_field\nnode: {}\nvalue: {{parent: {}}}\n",
                node(*slot),
                under
                    .filter(|under| under % FOLD_SLOTS != slot % FOLD_SLOTS)
                    .map_or_else(|| "null".to_owned(), node)
            )),
            FoldOp::Replace { slot, kind: of, n } => yaml(&format!(
                "op: replace_node\nnode:\n  key: {}\n  id: f{}\n  kind: {}\n  title: Replaced {n}\n",
                node(*slot),
                slot % FOLD_SLOTS,
                kind(*of)
            )),
            other => unreachable!("{other:?} is not an edit step"),
        }
    }

    /// The mutation of a step that declares, renames or removes a role or participation kind.
    fn declared(&self) -> Mutation {
        match self {
            FoldOp::Role { slot } => yaml(&format!(
                "op: add_role\nrole: {{key: {}, id: role{}}}\n",
                slot_key("r", *slot),
                slot % FOLD_SLOTS
            )),
            FoldOp::EditRole { slot, n } => yaml(&format!(
                "op: edit_role\nrole: {{key: {}, id: role{}x{}}}\n",
                slot_key("r", *slot),
                slot % FOLD_SLOTS,
                n % 2
            )),
            FoldOp::DropRole { slot } => yaml(&format!(
                "op: remove_role\nrole: {}\n",
                slot_key("r", *slot)
            )),
            FoldOp::Kind { slot } => yaml(&format!(
                "op: add_participation_kind\nkind: {{key: {}, id: kind{}}}\n",
                slot_key("k", *slot),
                slot % FOLD_SLOTS
            )),
            FoldOp::EditKind { slot, n } => yaml(&format!(
                "op: edit_participation_kind\nkind: {{key: {}, id: kind{}x{}}}\n",
                slot_key("k", *slot),
                slot % FOLD_SLOTS,
                n % 2
            )),
            FoldOp::DropKind { slot } => yaml(&format!(
                "op: remove_participation_kind\nkind: {}\n",
                slot_key("k", *slot)
            )),
            other => unreachable!("{other:?} is not a declaration step"),
        }
    }

    /// The mutation of a step that wires, equips or declares rather than adds or moves.
    fn attached(&self) -> Mutation {
        let node = |slot: u8| slot_key("n", slot);
        let resource =
            |which: u8, n: u8| format!("{{key: a_f{}, title: R{n}, tip: Tip {n}}}", which % 3);
        match self {
            FoldOp::Wire { slot, requires } => yaml(&format!(
                "op: add_edge\nedge: {{node: {}, requires: {}}}\n",
                node(*slot),
                node(*requires)
            )),
            FoldOp::Unwire { slot, requires } => yaml(&format!(
                "op: remove_edge\nedge: {{node: {}, requires: {}}}\n",
                node(*slot),
                node(*requires)
            )),
            FoldOp::Resource { slot, which } => yaml(&format!(
                "op: add_resource\nnode: {}\nresource: {}\n",
                node(*slot),
                resource(*which, 0)
            )),
            FoldOp::EditResource { slot, which } => yaml(&format!(
                "op: edit_resource\nnode: {}\nresource: {}\n",
                node(*slot),
                resource(*which, 1)
            )),
            FoldOp::DropResource { slot, which } => yaml(&format!(
                "op: remove_resource\nnode: {}\nresource: a_f{}\n",
                node(*slot),
                which % 3
            )),
            FoldOp::Participate { slot, role } => yaml(&format!(
                "op: set_participation\nnode: {}\nkind: k_owner\nsource: {}\n",
                node(*slot),
                slot_key("r", *role)
            )),
            FoldOp::Unparticipate { slot } => yaml(&format!(
                "op: clear_participation\nnode: {}\nkind: k_owner\n",
                node(*slot)
            )),
            other => unreachable!("{other:?} is not an attachment step"),
        }
    }

    fn mutation(&self, records: &Records) -> Mutation {
        let graph = records
            .journeys
            .get(&journey_id())
            .map(|journey| &journey.graph);
        let node = |slot: u8| slot_key("n", slot);
        let kind = |kind: u8| match kind % 3 {
            0 => "action",
            1 => "group",
            _ => "deliverable",
        };
        let parent = |parent: &Option<u8>, slot: u8| {
            parent
                .filter(|parent| parent % FOLD_SLOTS != slot % FOLD_SLOTS)
                .map_or_default(|parent| format!("\n  parent: {}", node(parent)))
        };
        match self {
            FoldOp::Add {
                slot,
                parent: under,
                kind: of,
            } => yaml(&format!(
                "op: add_node\nnode:\n  key: {}\n  id: f{}\n  kind: {}\n  title: Added {}{}\n",
                node(*slot),
                slot % FOLD_SLOTS,
                kind(*of),
                slot,
                parent(under, *slot)
            )),
            FoldOp::Title { .. }
            | FoldOp::Rename { .. }
            | FoldOp::Reparent { .. }
            | FoldOp::Replace { .. } => self.edited(),
            FoldOp::Wire { .. }
            | FoldOp::Unwire { .. }
            | FoldOp::Resource { .. }
            | FoldOp::EditResource { .. }
            | FoldOp::DropResource { .. }
            | FoldOp::Participate { .. }
            | FoldOp::Unparticipate { .. } => self.attached(),
            FoldOp::Role { .. }
            | FoldOp::EditRole { .. }
            | FoldOp::DropRole { .. }
            | FoldOp::Kind { .. }
            | FoldOp::EditKind { .. }
            | FoldOp::DropKind { .. } => self.declared(),
            FoldOp::Remove { slot } => remove_slot(graph, &node(*slot)),
            FoldOp::ExistingResource { .. }
            | FoldOp::EditExistingResource { .. }
            | FoldOp::DropExistingResource { .. } => self.on_existing(graph),
            FoldOp::Existing { .. }
            | FoldOp::AddExisting { .. }
            | FoldOp::RemoveExisting { .. }
            | FoldOp::WireExisting { .. }
            | FoldOp::UnwireExisting { .. }
            | FoldOp::Status { .. }
            | FoldOp::RouteLifecycle { .. } => self.whole_existing(graph),
            // A repeat of nothing, at the start of a draft.
            FoldOp::Again { .. } => yaml("op: set_journey_status\nstatus: active\n"),
            FoldOp::Other(op) => op.mutation(records),
        }
    }
}

/// A retitling of the node the graph holds at `index` (wrapping).
fn existing(graph: Option<&cairn_schema::Graph>, index: u16, n: u8) -> Mutation {
    let keys: Vec<&NodeKey> = graph.map_or_default(|graph| graph.nodes.as_map().keys().collect());
    match keys.get(usize::from(index) % keys.len().max(1)) {
        Some(key) => yaml(&format!(
            "op: set_node_field\nnode: {key}\nvalue: {{title: Existing {n}}}\n"
        )),
        None => yaml("op: set_node_field\nnode: n_missing\nvalue: {title: None}\n"),
    }
}

/// The key of the node the graph holds at `index` (wrapping), or one it does not hold.
fn existing_key(graph: Option<&cairn_schema::Graph>, index: u16) -> String {
    let keys: Vec<&NodeKey> = graph.map_or_default(|graph| graph.nodes.as_map().keys().collect());
    keys.get(usize::from(index) % keys.len().max(1))
        .map_or_else(|| "n_missing".to_owned(), ToString::to_string)
}

/// The removal of the node at `key`, naming all it reaches when the graph holds it.
fn remove_slot(graph: Option<&cairn_schema::Graph>, key: &str) -> Mutation {
    let key: NodeKey = parse(key);
    match graph {
        Some(graph) if graph.nodes.get(&key).is_some() => removal(graph, &key),
        _ => Mutation::RemoveNode {
            removal: cairn_schema::Removal {
                node: key,
                descendants: BTreeSet::new(),
                edges: BTreeSet::new(),
                resources: BTreeSet::new(),
                annotations: BTreeSet::new(),
                participations: BTreeSet::new(),
            },
        },
    }
}
