//! Folding a proposal's draft into its net result (I6): each later change to something the
//! proposal itself adds is written into that addition, and an addition the draft later cancels
//! is dropped with the change that cancels it, so a proposal reads as what it would do and not
//! as how it was drafted.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};

use cairn_schema::{
    AttachmentKey, DeletedId, Domain, DraftSource, Edge, JourneyStatus, KeyRefs, KindKey, Lineage,
    Mutation, Named, Node, NodeField, NodeFieldValue, NodeKey, ParticipationRef, Removal,
    ReviewItem, RoleKey,
};

use crate::edit;
use crate::records::Records;

/// PRD: I6.
/// Folds later changes to drafted additions into those additions, and drops add+remove pairs
/// that cancel out. Applying the result produces the same graph as applying `mutations` for
/// every valid draft, and never turns a refused draft into an accepted one.
#[must_use]
pub fn fold(
    mutations: &[Mutation],
    items: &[ReviewItem],
    taken: &Taken,
) -> (Vec<Mutation>, Vec<ReviewItem>) {
    let (folded, items, _) = fold_counted(mutations, items, taken);
    (folded, items)
}

/// What a fold cost, for the cost tests.
#[cfg_attr(not(feature = "testing"), expect(dead_code))]
#[derive(Clone, Copy, Debug)]
pub(crate) struct Cost {
    /// Each mutation taken and each reference inspected, over all passes.
    pub operations: u64,
    /// The passes made, the last of which dropped nothing.
    pub passes: u64,
}

/// [`fold`] and what it cost. Passes repeat until one drops nothing so chained cancellations
/// finish in one call.
#[cfg_attr(not(feature = "testing"), expect(dead_code))]
pub(crate) fn fold_counted(
    mutations: &[Mutation],
    items: &[ReviewItem],
    taken: &Taken,
) -> (Vec<Mutation>, Vec<ReviewItem>, Cost) {
    let (mut mutations, mut items) = (mutations.to_vec(), items.to_vec());
    let (mut operations, mut passes) = (0, 0);
    loop {
        let (next, kept, spent) = fold_once(&mutations, &items, taken);
        operations += spent;
        passes += 1;
        let dropped = next.len() != mutations.len() || kept.len() != items.len();
        (mutations, items) = (next, kept);
        if !dropped {
            break;
        }
    }
    (mutations, items, Cost { operations, passes })
}

fn fold_once(
    mutations: &[Mutation],
    items: &[ReviewItem],
    taken: &Taken,
) -> (Vec<Mutation>, Vec<ReviewItem>, u64) {
    let repeated = Repeated::of(mutations);
    let mut pass = Pass::new(taken, &repeated);
    for mutation in mutations {
        pass.take(mutation);
    }
    let kept = items
        .iter()
        .filter(
            |i| !matches!(i, ReviewItem::Cascade { removal } if pass.cancelled.contains(removal)),
        )
        .cloned()
        .collect();
    let ops = pass.operations.get();
    (pass.out.into_iter().flatten().collect(), kept, ops)
}

#[derive(Default)]
struct Repeated {
    nodes: BTreeSet<NodeKey>,
    roles: BTreeSet<RoleKey>,
    kinds: BTreeSet<KindKey>,
}

impl Repeated {
    fn of(mutations: &[Mutation]) -> Self {
        let (mut sn, mut sr, mut sk) = (BTreeSet::new(), BTreeSet::new(), BTreeSet::new());
        let mut rep = Self::default();
        for m in mutations {
            match m {
                Mutation::AddNode { node } if !sn.insert(&node.key) => {
                    rep.nodes.insert(node.key.clone());
                }
                Mutation::AddRole { role } if !sr.insert(&role.key) => {
                    rep.roles.insert(role.key.clone());
                }
                Mutation::AddParticipationKind { kind } if !sk.insert(&kind.key) => {
                    rep.kinds.insert(kind.key.clone());
                }
                _ => {}
            }
        }
        rep
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Lifecycle {
    Journey { status: JourneyStatus, live: bool },
    MissingJourney { deleted: bool },
    RouteOpen { live: bool },
    RouteClosed { can_open: bool },
    MissingRoute { deleted: bool },
    Deployment,
}

impl Default for Lifecycle {
    fn default() -> Self {
        Self::Journey {
            status: JourneyStatus::Active,
            live: false,
        }
    }
}

impl Lifecycle {
    fn is_open(self) -> bool {
        match self {
            Self::Journey { status, .. } => status.accepts_changes(),
            Self::RouteOpen { .. } => true,
            _ => false,
        }
    }

    fn has_live(self) -> bool {
        matches!(
            self,
            Self::Journey { live: true, .. } | Self::RouteOpen { live: true }
        )
    }
}

/// The keys the destination already holds or has retired, which an addition of the draft may
/// collide with and so is not folded or cancelled.
#[derive(Clone, Debug, Default)]
pub struct Taken {
    nodes: BTreeSet<NodeKey>,
    roles: BTreeSet<RoleKey>,
    kinds: BTreeSet<KindKey>,
    live_requires: BTreeMap<NodeKey, BTreeSet<NodeKey>>,
    live_resources: BTreeSet<(NodeKey, AttachmentKey)>,
    lifecycle: Lifecycle,
}

impl Taken {
    /// The keys `destination` holds in `records`: its graph, a route's draft and every
    /// published version of it, retired keys included.
    #[must_use]
    pub fn of(records: &Records, destination: &Domain) -> Self {
        let mut taken = Self::default();
        match destination {
            Domain::Journey(id) => {
                if let Some(j) = records.journeys.get(id) {
                    taken.lifecycle = Lifecycle::Journey {
                        status: j.header.status,
                        live: true,
                    };
                    taken.take(&j.graph);
                    taken.hold(&j.graph);
                } else {
                    let deleted = records
                        .deleted
                        .contains_key(&DeletedId::Journey(id.clone()));
                    taken.lifecycle = Lifecycle::MissingJourney { deleted };
                }
            }
            Domain::Route(id) => {
                if let Some(route) = records.routes.get(id) {
                    if let Some(draft) = route.draft.as_ref() {
                        taken.lifecycle = Lifecycle::RouteOpen { live: true };
                        taken.take(&draft.graph);
                        taken.hold(&draft.graph);
                    } else {
                        let latest = route.versions.iter().next_back().copied();
                        let loaded = latest.and_then(|v| {
                            records.versions.get(&Lineage {
                                route: id.clone(),
                                version: v,
                            })
                        });
                        taken.lifecycle = Lifecycle::RouteClosed {
                            can_open: latest.is_none() || loaded.is_some(),
                        };
                        if let Some(ver) = loaded {
                            taken.hold(&ver.graph);
                        }
                    }
                } else {
                    let deleted = records.deleted.contains_key(&DeletedId::Route(id.clone()));
                    taken.lifecycle = Lifecycle::MissingRoute { deleted };
                }
                for ver in records.versions.values().filter(|v| v.route == *id) {
                    taken.take(&ver.graph);
                }
            }
            Domain::Deployment => taken.lifecycle = Lifecycle::Deployment,
        }
        taken
    }

    fn hold(&mut self, graph: &cairn_schema::Graph) {
        for n in graph.nodes.values() {
            self.live_requires
                .insert(n.key.clone(), n.requires.iter().cloned().collect());
            self.live_resources
                .extend(n.resources.iter().map(|r| (n.key.clone(), r.key.clone())));
        }
    }

    fn take(&mut self, graph: &cairn_schema::Graph) {
        self.nodes.extend(
            graph
                .nodes
                .as_map()
                .keys()
                .chain(&graph.retired_keys.nodes)
                .cloned(),
        );
        self.roles.extend(
            graph
                .roles
                .as_map()
                .keys()
                .chain(&graph.retired_keys.roles)
                .cloned(),
        );
        self.kinds.extend(
            graph
                .participation_kinds
                .as_map()
                .keys()
                .chain(&graph.retired_keys.kinds)
                .cloned(),
        );
    }
}

type RefMap<K> = BTreeMap<K, BTreeSet<usize>>;

fn ref_set<K: Ord + Clone>(map: &mut RefMap<K>, key: &K, idx: usize, add: bool) {
    if add {
        map.entry(key.clone()).or_default().insert(idx);
    } else if let Some(set) = map.get_mut(key) {
        set.remove(&idx);
    }
}

#[derive(Default)]
struct State {
    slot_named: Vec<Named>,
    children: RefMap<NodeKey>,
    dependents: RefMap<NodeKey>,
    other_nodes: RefMap<NodeKey>,
    roles_in: RefMap<RoleKey>,
    kinds_in: RefMap<KindKey>,
    nodes: BTreeMap<NodeKey, usize>,
    edges: BTreeMap<Edge, usize>,
    roles: BTreeMap<RoleKey, usize>,
    kinds: BTreeMap<KindKey, usize>,
    resources: BTreeMap<(NodeKey, AttachmentKey), usize>,
    fields: BTreeMap<(NodeKey, NodeField), usize>,
    seen_edges: BTreeSet<Edge>,
    seen_resources: BTreeSet<(NodeKey, AttachmentKey)>,
    removed_live: BTreeSet<NodeKey>,
}

struct Pass<'a> {
    taken: &'a Taken,
    repeated: &'a Repeated,
    out: Vec<Option<Mutation>>,
    s: State,
    lifecycle: Lifecycle,
    opaque: bool,
    cancelled: BTreeSet<Removal>,
    operations: Cell<u64>,
}

impl<'a> Pass<'a> {
    fn new(taken: &'a Taken, repeated: &'a Repeated) -> Self {
        Self {
            taken,
            repeated,
            out: Vec::new(),
            s: State::default(),
            lifecycle: taken.lifecycle,
            opaque: false,
            cancelled: BTreeSet::new(),
            operations: Cell::new(0),
        }
    }

    fn count(&self, n: u64) {
        self.operations.set(self.operations.get() + n);
    }

    fn active(&self) -> bool {
        self.lifecycle.is_open() && !self.opaque
    }

    fn is_live(&self, key: &NodeKey) -> bool {
        self.lifecycle.has_live()
            && self.taken.live_requires.contains_key(key)
            && !self.s.removed_live.contains(key)
    }

    fn push(&mut self, mutation: &Mutation) -> usize {
        let idx = self.out.len();
        self.out.push(Some(mutation.clone()));
        self.s.slot_named.push(Named::default());
        self.index_slot(idx, true);
        idx
    }

    fn apply_named(&mut self, idx: usize, named: &Named, add: bool) {
        if add {
            self.count((named.nodes.len() + named.roles.len() + named.kinds.len()) as u64);
        }
        for k in &named.nodes {
            ref_set(&mut self.s.other_nodes, k, idx, add);
        }
        for k in &named.roles {
            ref_set(&mut self.s.roles_in, k, idx, add);
        }
        for k in &named.kinds {
            ref_set(&mut self.s.kinds_in, k, idx, add);
        }
    }

    fn slot_names(&self, idx: usize) -> Named {
        match self.out.get(idx).and_then(Option::as_ref) {
            Some(Mutation::AddNode { node }) => {
                let mut named = Named::default();
                named.add_node_but_requirements(node);
                named
            }
            Some(other) => other.names(),
            None => Named::default(),
        }
    }

    fn index_slot(&mut self, idx: usize, add: bool) {
        if let Some(Mutation::AddNode { node }) = self.out.get(idx).and_then(Option::as_ref) {
            if let Some(p) = &node.parent {
                ref_set(&mut self.s.children, p, idx, add);
            }
            if add {
                self.count(node.requires.len() as u64);
            }
            for req in node.requires.iter() {
                ref_set(&mut self.s.dependents, req, idx, add);
            }
        }
        let named = if add {
            self.slot_names(idx)
        } else {
            self.s
                .slot_named
                .get_mut(idx)
                .map_or_default(std::mem::take)
        };
        self.apply_named(idx, &named, add);
        if add && let Some(slot) = self.s.slot_named.get_mut(idx) {
            *slot = named;
        }
    }

    fn drop_slot(&mut self, idx: usize) {
        self.index_slot(idx, false);
        if let Some(slot) = self.out.get_mut(idx) {
            *slot = None;
        }
    }

    fn sync_named(&mut self, idx: usize) {
        let old = self
            .s
            .slot_named
            .get_mut(idx)
            .map_or_default(std::mem::take);
        self.apply_named(idx, &old, false);
        let named = self.slot_names(idx);
        self.apply_named(idx, &named, true);
        if let Some(slot) = self.s.slot_named.get_mut(idx) {
            *slot = named;
        }
    }

    fn barrier(&mut self) {
        self.s.nodes.clear();
        self.s.edges.clear();
        self.s.roles.clear();
        self.s.kinds.clear();
        self.s.resources.clear();
        self.s.fields.clear();
    }

    fn node_mut(&mut self, at: usize) -> Option<&mut Node<KeyRefs>> {
        match self.out.get_mut(at)?.as_mut()? {
            Mutation::AddNode { node } => Some(node),
            _ => None,
        }
    }

    fn drafted_at(&self, idx: usize) -> Option<&Node<KeyRefs>> {
        match self.out.get(idx)?.as_ref()? {
            Mutation::AddNode { node } if self.s.nodes.get(&node.key) == Some(&idx) => Some(node),
            _ => None,
        }
    }

    fn removal_scope(&self, removal: &Removal) -> Option<(BTreeSet<NodeKey>, BTreeSet<usize>)> {
        let &root_at = self.s.nodes.get(&removal.node)?;
        let mut keys = BTreeSet::from([removal.node.clone()]);
        let mut indices = BTreeSet::from([root_at]);
        let mut queue = vec![removal.node.clone()];
        while let Some(key) = queue.pop() {
            for &child_at in self.s.children.get(&key).into_iter().flatten() {
                self.count(1);
                let node = self.drafted_at(child_at)?;
                if indices.insert(child_at) {
                    keys.insert(node.key.clone());
                    queue.push(node.key.clone());
                }
            }
        }
        if removal.descendants.len() + 1 != keys.len()
            || !removal
                .descendants
                .iter()
                .all(|k| k != &removal.node && keys.contains(k))
        {
            return None;
        }
        for key in &keys {
            for &idx in self.s.other_nodes.get(key).into_iter().flatten() {
                self.count(1);
                if !indices.contains(&idx) {
                    return None;
                }
            }
        }
        Some((keys, indices))
    }

    fn try_cancel_removal(&mut self, removal: &Removal) -> bool {
        if !removal.annotations.is_empty() {
            return false;
        }
        let Some((scope_keys, scope_idx)) = self.removal_scope(removal) else {
            return false;
        };
        let (mut edges, mut res, mut parts, mut trim) = (
            BTreeSet::new(),
            BTreeSet::new(),
            BTreeSet::new(),
            Vec::new(),
        );
        for &at in &scope_idx {
            let Some(node) = self.drafted_at(at) else {
                return false;
            };
            for req in node.requires.iter() {
                self.count(1);
                edges.insert(Edge {
                    node: node.key.clone(),
                    requires: req.clone(),
                });
            }
            res.extend(node.resources.iter().map(|r| r.key.clone()));
            parts.extend(
                node.participations
                    .as_map()
                    .keys()
                    .map(|k| ParticipationRef {
                        node: node.key.clone(),
                        kind: k.clone(),
                    }),
            );
            for &dep_at in self.s.dependents.get(&node.key).into_iter().flatten() {
                self.count(1);
                if scope_idx.contains(&dep_at) {
                    continue;
                }
                let Some(dep) = self.drafted_at(dep_at) else {
                    return false;
                };
                edges.insert(Edge {
                    node: dep.key.clone(),
                    requires: node.key.clone(),
                });
                trim.push((dep_at, node.key.clone()));
            }
        }
        if edges != removal.edges || res != removal.resources || parts != removal.participations {
            return false;
        }
        for (dep_at, req) in trim {
            if let Some(d) = self.node_mut(dep_at) {
                edit::remove_requirement(d, &req);
            }
            ref_set(&mut self.s.dependents, &req, dep_at, false);
        }
        for key in &scope_keys {
            self.s.nodes.remove(key);
        }
        for at in scope_idx {
            self.drop_slot(at);
        }
        self.cancelled.insert(removal.clone());
        true
    }

    fn take_lifecycle(&mut self, mutation: &Mutation) -> bool {
        match mutation {
            Mutation::CreateJourney { from, .. } => {
                self.barrier();
                if matches!(self.lifecycle, Lifecycle::MissingJourney { deleted: false }) {
                    self.lifecycle = Lifecycle::Journey {
                        status: JourneyStatus::Active,
                        live: false,
                    };
                    self.opaque |= from.is_some();
                }
            }
            Mutation::CreateRoute { .. } => {
                self.barrier();
                if matches!(self.lifecycle, Lifecycle::MissingRoute { deleted: false }) {
                    self.lifecycle = Lifecycle::RouteClosed { can_open: true };
                }
            }
            Mutation::SetJourneyStatus { status } => {
                self.barrier();
                if let Lifecycle::Journey { status: from, live } = self.lifecycle
                    && from.moves().contains(status)
                {
                    self.lifecycle = Lifecycle::Journey {
                        status: *status,
                        live,
                    };
                }
            }
            Mutation::OpenDraft { source } => {
                self.barrier();
                if matches!(self.lifecycle, Lifecycle::RouteClosed { can_open: true }) {
                    self.lifecycle = Lifecycle::RouteOpen {
                        live: matches!(source, DraftSource::Edit),
                    };
                }
            }
            Mutation::DiscardDraft {} | Mutation::PublishDraft {} => {
                self.barrier();
                if matches!(self.lifecycle, Lifecycle::RouteOpen { .. }) {
                    self.lifecycle = Lifecycle::RouteClosed { can_open: false };
                }
            }
            Mutation::InsertRoute { .. } | Mutation::ApplyProposal { .. } => {
                self.barrier();
                self.opaque = true;
            }
            Mutation::EditJourney { .. }
            | Mutation::EditRoute { .. }
            | Mutation::SetRouteRetired { .. }
            | Mutation::CreateIdentity { .. }
            | Mutation::EditIdentity { .. }
            | Mutation::SetDefaultOwner { .. } => {}
            _ => return false,
        }
        self.push(mutation);
        true
    }

    #[allow(clippy::too_many_lines)]
    fn take(&mut self, mutation: &Mutation) {
        self.count(1);
        if self.take_lifecycle(mutation) {
            return;
        }
        if !self.active() {
            if let Mutation::RemoveNode { removal } = mutation {
                self.s.removed_live.extend(removal.nodes().cloned());
            }
            self.push(mutation);
            return;
        }
        match mutation {
            Mutation::AddNode { node } => {
                let idx = self.push(mutation);
                if !self.taken.nodes.contains(&node.key) && !self.repeated.nodes.contains(&node.key)
                {
                    self.s.nodes.insert(node.key.clone(), idx);
                } else {
                    self.s.nodes.remove(&node.key);
                }
            }
            Mutation::SetNodeField { node, value } => {
                if let Some(&at) = self.s.nodes.get(node) {
                    let old_parent = self.drafted_at(at).and_then(|n| n.parent.clone());
                    if self.node_mut(at).is_some_and(|d| value.clone().write(d)) {
                        if let NodeFieldValue::Parent(new_parent) = value {
                            if let Some(old) = old_parent {
                                ref_set(&mut self.s.children, &old, at, false);
                            }
                            if let Some(new) = new_parent {
                                ref_set(&mut self.s.children, new, at, true);
                            }
                            self.sync_named(at);
                        } else if Named::of_value(value).is_some() {
                            self.sync_named(at);
                        }
                        return;
                    }
                } else if !matches!(value, NodeFieldValue::Checklist(_)) && self.is_live(node) {
                    let slot = (node.clone(), value.field());
                    if let Some(&prev) = self.s.fields.get(&slot)
                        && let Some(Mutation::SetNodeField { value: old, .. }) =
                            self.out.get_mut(prev).and_then(Option::as_mut)
                    {
                        *old = value.clone();
                        if Named::of_value(value).is_some() {
                            self.sync_named(prev);
                        }
                        return;
                    }
                    let idx = self.push(mutation);
                    self.s.fields.insert(slot, idx);
                    return;
                }
                self.push(mutation);
            }
            Mutation::ReplaceNode { node } => {
                if let Some(&at) = self.s.nodes.get(&node.key)
                    && self.drafted_at(at).is_some_and(|d| d.kind() == node.kind())
                {
                    self.index_slot(at, false);
                    if let Some(d) = self.node_mut(at) {
                        *d = node.clone();
                    }
                    self.index_slot(at, true);
                    return;
                }
                self.s.nodes.remove(&node.key);
                self.s.fields.retain(|(k, _), _| k != &node.key);
                self.s.edges.retain(|e, _| e.node != node.key);
                self.s.resources.retain(|(k, _), _| k != &node.key);
                self.s.seen_edges.extend(node.requires.iter().map(|r| Edge {
                    node: node.key.clone(),
                    requires: r.clone(),
                }));
                self.s.seen_resources.extend(
                    node.resources
                        .iter()
                        .map(|r| (node.key.clone(), r.key.clone())),
                );
                self.push(mutation);
            }
            Mutation::SetParticipation { node, kind, source } => {
                if let Some(&at) = self.s.nodes.get(node)
                    && self
                        .node_mut(at)
                        .is_some_and(|d| edit::set_participation(d, kind, Some(source.clone())))
                {
                    self.sync_named(at);
                    return;
                }
                self.push(mutation);
            }
            Mutation::ClearParticipation { node, kind } => {
                if let Some(&at) = self.s.nodes.get(node)
                    && self.node_mut(at).is_some_and(|d| {
                        d.participations.as_map().contains_key(kind)
                            && edit::set_participation(d, kind, None)
                    })
                {
                    self.sync_named(at);
                    return;
                }
                self.push(mutation);
            }
            Mutation::AddEdge { edge } => {
                if let Some(&at) = self.s.nodes.get(&edge.node) {
                    if edge.node != edge.requires
                        && self.node_mut(at).is_some_and(|d| {
                            d.requires.as_set().contains(&edge.requires)
                                || edit::add_requirement(d, &edge.requires)
                        })
                    {
                        ref_set(&mut self.s.dependents, &edge.requires, at, true);
                        return;
                    }
                    self.push(mutation);
                    return;
                }
                let idx = self.push(mutation);
                let free = edge.node != edge.requires
                    && self.is_live(&edge.node)
                    && self
                        .taken
                        .live_requires
                        .get(&edge.node)
                        .is_some_and(|r| !r.contains(&edge.requires));
                if free && self.s.seen_edges.insert(edge.clone()) {
                    self.s.edges.insert(edge.clone(), idx);
                } else {
                    self.s.edges.remove(edge);
                }
            }
            Mutation::RemoveEdge { edge } => {
                if let Some(&at) = self.s.nodes.get(&edge.node)
                    && let Some(d) = self.node_mut(at)
                    && d.requires.as_set().contains(&edge.requires)
                {
                    edit::remove_requirement(d, &edge.requires);
                    ref_set(&mut self.s.dependents, &edge.requires, at, false);
                } else if let Some(at) = self.s.edges.remove(edge) {
                    self.drop_slot(at);
                } else {
                    self.push(mutation);
                }
            }
            Mutation::AddResource { node, resource } => {
                if let Some(&at) = self.s.nodes.get(node) {
                    if let Some(d) = self.node_mut(at)
                        && !d.resources.iter().any(|r| r.key == resource.key)
                    {
                        edit::put_resource(d, resource.clone());
                        self.sync_named(at);
                        return;
                    }
                    self.push(mutation);
                    return;
                }
                let idx = self.push(mutation);
                let slot = (node.clone(), resource.key.clone());
                let free = self.is_live(node) && !self.taken.live_resources.contains(&slot);
                if free && self.s.seen_resources.insert(slot.clone()) {
                    self.s.resources.insert(slot, idx);
                } else {
                    self.s.resources.remove(&slot);
                }
            }
            Mutation::EditResource { node, resource } => {
                let slot = (node.clone(), resource.key.clone());
                if let Some(&at) = self.s.nodes.get(node)
                    && let Some(d) = self.node_mut(at)
                    && d.resources.iter().any(|r| r.key == resource.key)
                {
                    edit::put_resource(d, resource.clone());
                    self.sync_named(at);
                } else if let Some(&at) = self.s.resources.get(&slot)
                    && let Some(Mutation::AddResource { resource: held, .. }) =
                        self.out.get_mut(at).and_then(Option::as_mut)
                {
                    *held = resource.clone();
                    self.sync_named(at);
                } else {
                    self.push(mutation);
                }
            }
            Mutation::RemoveResource { node, resource } => {
                let slot = (node.clone(), resource.clone());
                if let Some(&at) = self.s.nodes.get(node)
                    && let Some(d) = self.node_mut(at)
                    && let Some(pos) = d.resources.iter().position(|r| r.key == *resource)
                {
                    d.resources.remove(pos);
                    self.sync_named(at);
                } else if let Some(at) = self.s.resources.remove(&slot) {
                    self.drop_slot(at);
                } else {
                    self.push(mutation);
                }
            }
            Mutation::AddRole { role } => {
                let idx = self.push(mutation);
                if !self.taken.roles.contains(&role.key) && !self.repeated.roles.contains(&role.key)
                {
                    self.s.roles.insert(role.key.clone(), idx);
                } else {
                    self.s.roles.remove(&role.key);
                }
            }
            Mutation::EditRole { role } => {
                if let Some(&at) = self.s.roles.get(&role.key)
                    && let Some(Mutation::AddRole { role: held }) =
                        self.out.get_mut(at).and_then(Option::as_mut)
                {
                    *held = role.clone();
                } else {
                    self.push(mutation);
                }
            }
            Mutation::RemoveRole { role } => {
                if let Some(&at) = self.s.roles.get(role)
                    && self
                        .s
                        .roles_in
                        .get(role)
                        .is_none_or(|s| s.iter().all(|&i| i == at))
                {
                    self.s.roles.remove(role);
                    self.drop_slot(at);
                } else {
                    self.push(mutation);
                }
            }
            Mutation::AddParticipationKind { kind } => {
                let idx = self.push(mutation);
                if kind.key != KindKey::owner()
                    && !self.taken.kinds.contains(&kind.key)
                    && !self.repeated.kinds.contains(&kind.key)
                {
                    self.s.kinds.insert(kind.key.clone(), idx);
                } else {
                    self.s.kinds.remove(&kind.key);
                }
            }
            Mutation::EditParticipationKind { kind } => {
                if let Some(&at) = self.s.kinds.get(&kind.key)
                    && let Some(Mutation::AddParticipationKind { kind: held }) =
                        self.out.get_mut(at).and_then(Option::as_mut)
                {
                    *held = kind.clone();
                } else {
                    self.push(mutation);
                }
            }
            Mutation::RemoveParticipationKind { kind } => {
                if let Some(&at) = self.s.kinds.get(kind)
                    && self
                        .s
                        .kinds_in
                        .get(kind)
                        .is_none_or(|s| s.iter().all(|&i| i == at))
                {
                    self.s.kinds.remove(kind);
                    self.drop_slot(at);
                } else {
                    self.push(mutation);
                }
            }
            Mutation::RemoveNode { removal } => {
                if !self.try_cancel_removal(removal) {
                    self.barrier();
                    self.s.removed_live.extend(removal.nodes().cloned());
                    self.push(mutation);
                }
            }
            _ => {
                self.barrier();
                self.push(mutation);
            }
        }
    }
}
