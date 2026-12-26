//! Inserting a route (B13): one mutation copies a published route version into the
//! patch's journey under a chosen parent, with every key it creates derived
//! from the insertion's key ([`crate::insertion::mint`]), the route's roles and kinds
//! mapped onto the graph's, the nodes the insertion leaves out dropped with their subtrees,
//! and the wiring to the graph's own nodes added in the same event. Each copied root keeps a
//! pointer to the version it came from and nothing else is recorded. The handler checks what
//! is only knowable at this position (the route, the version, the keys the mutation names)
//! and writes; every mapping mistake the copy makes (two filling decisions for one role, a
//! dangling reference, a cycle, a duplicate sibling id) is an ordinary violation of the graph
//! the patch produces, found by the one validation pipeline.
//!
//! Cost: one tree of the route version, O(n log n) for its n nodes, one pass over the
//! host's nodes for the root's siblings and the resource keys it holds, and one write per
//! record the insertion makes.

use std::collections::{BTreeMap, BTreeSet};

use cairn_schema::limits::NODE_COUNT_MAX;
use cairn_schema::{
    AttachmentKey, Edge, EdgeEnd, Graph, GraphRecord, InsertedEdge, InsertionKey, KindChoice,
    KindKey, Limit, Lineage, Mutation, Node, NodeKey, NodeState, ParticipationKind, Payload, Role,
    RoleChoice, RoleKey, Route, RouteId, RouteVersion, Slug, Title, ViolationCode, Write,
};

use super::Session;
use crate::graph::Tree;
use crate::insertion::{Refusal, Remap, default_kind, default_role, mint};

/// Applies an `insert_route` mutation.
pub(super) fn apply(session: &mut Session<'_>, mutation: &Mutation) -> Vec<Write> {
    let Mutation::InsertRoute {
        insertion,
        route,
        parent,
        root_id,
        root_title,
        roles,
        kinds,
        omit,
        edges,
    } = mutation
    else {
        unreachable!("{mutation:?} is not an insertion")
    };
    let request = Request {
        insertion,
        route,
        parent: parent.as_ref(),
        root_id: root_id.as_ref(),
        root_title: root_title.as_ref(),
        roles,
        kinds,
        omit,
        edges,
    };
    let Some(host) = session.graph() else {
        unreachable!("a graph mutation targets an existing graph")
    };
    let sources = Sources {
        routes: &session.candidate.routes,
        versions: &session.candidate.versions,
    };
    let planned = match plan(host, &sources, &request) {
        Ok(planned) => planned,
        Err(problems) => {
            for problem in problems {
                session.reject(problem.code, problem.node.as_ref(), problem.message);
                if let Some(found) = session.violations.last_mut() {
                    found.limit = problem.limit;
                }
            }
            return Vec::new();
        }
    };
    let nested_includes: Vec<NodeKey> = planned
        .nodes
        .iter()
        .filter(|node| node.payload.includes().is_some())
        .map(|node| node.key.clone())
        .collect();
    if nested_includes.is_empty() {
        return writes(session, planned);
    }
    expand_inserted_includes(session, planned, nested_includes, &request.route.route)
}

/// Expands any include groups brought in by a journey `insert_route` in the same event.
fn expand_inserted_includes(
    session: &mut Session<'_>,
    planned: Plan,
    nested_includes: Vec<NodeKey>,
    route_id: &RouteId,
) -> Vec<Write> {
    let Some(host) = session.graph() else {
        unreachable!("a graph mutation targets an existing graph")
    };
    let mut working = host.clone();
    for role in &planned.roles {
        // intentional-discard: populating temporary working graph for tree ordering
        let _ = working.roles.put(role.clone());
    }
    for kind in &planned.kinds {
        // intentional-discard: populating temporary working graph for tree ordering
        let _ = working.participation_kinds.put(kind.clone());
    }
    for node in &planned.nodes {
        // intentional-discard: populating temporary working graph for tree ordering
        let _ = working.nodes.put(node.clone());
    }
    let tree = Tree::build(&working);
    let mut start: Vec<(NodeKey, Vec<RouteId>)> = nested_includes
        .into_iter()
        .map(|key| (key, vec![route_id.clone()]))
        .collect();
    start.sort_by(|(left, _), (right, _)| {
        tree.path(left)
            .cmp(&tree.path(right))
            .then_with(|| left.cmp(right))
    });
    let sources = Sources {
        routes: &session.candidate.routes,
        versions: &session.candidate.versions,
    };
    match crate::compose::expand(&mut working, &sources, &start) {
        Ok(expanded) => {
            let mut out = writes(session, planned);
            for record in expanded {
                let state = match &record {
                    GraphRecord::Node(node) => {
                        Some((node.key.clone(), NodeState::initial(node.kind())))
                    }
                    _ => None,
                };
                out.push(session.put(record));
                if let Some((node, state)) = state {
                    out.push(session.put(GraphRecord::NodeState { node, state }));
                }
            }
            out
        }
        Err(problems) => {
            for problem in problems {
                session.reject(problem.code, problem.node.as_ref(), problem.message);
                if let Some(found) = session.violations.last_mut() {
                    found.limit = problem.limit;
                }
            }
            Vec::new()
        }
    }
}

/// The route headers and published versions an insertion or include expansion reads.
pub(crate) struct Sources<'a> {
    pub routes: &'a BTreeMap<RouteId, Route>,
    pub versions: &'a BTreeMap<Lineage, RouteVersion>,
}

/// The mutation's arguments.
pub(crate) struct Request<'a> {
    pub insertion: &'a InsertionKey,
    pub route: &'a Lineage,
    pub parent: Option<&'a NodeKey>,
    pub root_id: Option<&'a Slug>,
    pub root_title: Option<&'a Title>,
    pub roles: &'a BTreeMap<RoleKey, RoleChoice>,
    pub kinds: &'a BTreeMap<KindKey, KindChoice>,
    pub omit: &'a BTreeSet<NodeKey>,
    pub edges: &'a [InsertedEdge],
}

/// Something that stops the insertion.
pub(crate) struct Problem {
    pub code: ViolationCode,
    /// The node of the graph (or the minted key) it is about, which gives it a path.
    pub node: Option<NodeKey>,
    pub limit: Option<Limit>,
    pub message: String,
}

impl Problem {
    fn invalid(message: impl Into<String>) -> Self {
        Self {
            code: ViolationCode::InsertionInvalid,
            node: None,
            limit: None,
            message: message.into(),
        }
    }

    fn at(mut self, node: &NodeKey) -> Self {
        self.node = Some(node.clone());
        self
    }

    /// A key the insertion would mint that the graph holds or retired.
    fn taken(key: &str, what: &str) -> Self {
        Self {
            code: ViolationCode::InsertionKeyTaken,
            node: None,
            limit: None,
            message: format!(
                "the {what} key {key} the insertion would mint is held or was retired by the graph"
            ),
        }
    }

    fn past(limit: Limit, node: Option<&NodeKey>, message: impl Into<String>) -> Self {
        Self {
            code: ViolationCode::LimitExceeded,
            node: node.cloned(),
            limit: Some(limit),
            message: message.into(),
        }
    }
}

/// What the insertion writes.
pub(crate) struct Plan {
    pub roles: Vec<Role<cairn_schema::KeyRefs>>,
    pub kinds: Vec<ParticipationKind<cairn_schema::KeyRefs>>,
    pub nodes: Vec<Node<cairn_schema::KeyRefs>>,
    pub host_edges: Vec<Edge>,
}

/// B13 steps 1 to 3 and the wiring: checks the request against the route version and the
/// graph, and builds what to write, or every problem found.
pub(crate) fn plan(
    host: &Graph,
    sources: &Sources<'_>,
    request: &Request<'_>,
) -> Result<Plan, Vec<Problem>> {
    let version = admit_route(sources, request)?;
    let tree = Tree::build(&version.graph);
    let mut problems = Vec::new();
    let excluded = excluded_nodes(&tree, request.omit);
    // The roots that are placed: a root left out takes its subtree with it.
    let roots: BTreeSet<NodeKey> = tree
        .roots()
        .iter()
        .filter(|key| !excluded.contains(*key))
        .cloned()
        .collect();
    if roots.is_empty() {
        return Err(vec![Problem::invalid(
            "the route has no node left to insert",
        )]);
    }
    if roots.len() > 1 && (request.root_id.is_some() || request.root_title.is_some()) {
        return Err(vec![Problem::invalid(
            "a root id or title can be given only when one root is inserted",
        )]);
    }
    check_names(host, &version.graph, request, &excluded, &mut problems);
    let (roles, added_roles) = map_roles(host, &version.graph, request, &mut problems);
    let (kinds, added_kinds) = map_kinds(host, &version.graph, request, &mut problems);
    // A mapping that failed leaves a route key without a graph key to copy under.
    if !problems.is_empty() {
        return Err(problems);
    }
    let mut nodes = copy_nodes(
        host,
        &version.graph,
        request,
        &Copying {
            roots: &roots,
            excluded: &excluded,
            roles: &roles,
            kinds: &kinds,
        },
        &mut problems,
    );
    let mut host_edges = Vec::new();
    wire(host, request, &mut nodes, &mut host_edges, &mut problems);
    limits(host, &nodes, &added_roles, &added_kinds, &mut problems);
    if !problems.is_empty() {
        return Err(problems);
    }
    Ok(Plan {
        roles: added_roles,
        kinds: added_kinds,
        nodes: nodes.into_values().collect(),
        host_edges,
    })
}

/// What the copy needs beside the request.
struct Copying<'a> {
    roots: &'a BTreeSet<NodeKey>,
    excluded: &'a BTreeSet<NodeKey>,
    roles: &'a BTreeMap<RoleKey, RoleKey>,
    kinds: &'a BTreeMap<KindKey, KindKey>,
}

/// B13 step 3: every route node not left out, under its minted key with its references
/// translated; the roots take the parent, id, and title. Also a
/// problem for each key the graph holds or retired.
fn copy_nodes(
    host: &Graph,
    route: &Graph,
    request: &Request<'_>,
    copying: &Copying<'_>,
    problems: &mut Vec<Problem>,
) -> BTreeMap<NodeKey, Node<cairn_schema::KeyRefs>> {
    let held_resources = held_resource_keys(host);
    let remap_node = |key: &NodeKey| mint::<NodeKey>(request.insertion, key.as_str());
    let remap_role = |key: &RoleKey| match copying.roles.get(key) {
        Some(mapped) => mapped.clone(),
        None => unreachable!("every role of a valid route is mapped: {key}"),
    };
    let remap_kind = |key: &KindKey| {
        if *key == KindKey::owner() {
            return KindKey::owner();
        }
        match copying.kinds.get(key) {
            Some(mapped) => mapped.clone(),
            None => unreachable!("every kind of a valid route is mapped: {key}"),
        }
    };
    let remap_resource =
        |key: &AttachmentKey| mint::<AttachmentKey>(request.insertion, key.as_str());
    let mut remap = Remap {
        node: &remap_node,
        role: &remap_role,
        kind: &remap_kind,
        resource: &remap_resource,
        draft_too_long: None,
        kinds_collapsed: false,
    };
    let mut nodes = BTreeMap::new();
    let mut siblings: BTreeSet<Slug> = host
        .nodes
        .values()
        .filter(|node| node.parent.as_ref() == request.parent)
        .map(|node| node.id.clone())
        .collect();
    let kept = route
        .nodes
        .values()
        .filter(|node| !copying.excluded.contains(&node.key));
    for original in kept {
        let mut copy = match remap.copy(original) {
            Ok(copy) => copy,
            Err(Refusal::DraftTooLong(message)) => {
                problems.push(Problem::past(
                    Limit::BodyBytes,
                    Some(&original.key),
                    message,
                ));
                continue;
            }
            Err(Refusal::KindsCollapsed) => {
                problems.push(Problem::invalid(format!(
                    "route node {} has participations of two kinds that map to one kind of the graph",
                    original.key
                )));
                continue;
            }
        };
        if let Payload::Milestone(milestone) = &mut copy.payload {
            milestone.is_final = false;
        }
        check_copied_keys(host, &held_resources, &copy, problems);
        if copying.roots.contains(&original.key) {
            place_root(request, &mut siblings, original, &mut copy, problems);
            copy.from_route = Some(request.route.clone());
        }
        nodes.insert(copy.key.clone(), copy);
    }
    nodes
}

fn check_copied_keys(
    host: &Graph,
    held_resources: &BTreeSet<AttachmentKey>,
    copy: &Node<cairn_schema::KeyRefs>,
    problems: &mut Vec<Problem>,
) {
    if host.nodes.get(&copy.key).is_some() || host.retired_keys.nodes.contains(&copy.key) {
        problems.push(Problem::taken(copy.key.as_str(), "node"));
    }
    for resource in &copy.resources {
        if held_resources.contains(&resource.key) {
            problems.push(Problem::taken(resource.key.as_str(), "resource"));
        }
    }
}

/// A root's place in the graph: under the parent, with the id and title asked for or the
/// route root's own (its id suffixed when a sibling has it).
fn place_root(
    request: &Request<'_>,
    siblings: &mut BTreeSet<Slug>,
    original: &Node<cairn_schema::KeyRefs>,
    copy: &mut Node<cairn_schema::KeyRefs>,
    problems: &mut Vec<Problem>,
) {
    copy.parent = request.parent.cloned();
    copy.id = match request.root_id {
        Some(id) => id.clone(),
        None => free_id(siblings, &original.id).unwrap_or_else(|| {
            problems.push(Problem::invalid(
                "the root's id has no free numeric suffix that fits an id",
            ));
            original.id.clone()
        }),
    };
    siblings.insert(copy.id.clone());
    if let Some(title) = request.root_title {
        copy.title = title.clone();
    }
}

/// The version the insertion is on, with its route's header checked: not retired, and
/// published.
fn admit_route<'a>(
    sources: &Sources<'a>,
    request: &Request<'_>,
) -> Result<&'a RouteVersion, Vec<Problem>> {
    let route = &request.route.route;
    let mut problems = Vec::new();
    match sources.routes.get(route) {
        None => problems.push(Problem::invalid(format!("route {route} does not exist"))),
        Some(held) if held.header.retired => {
            problems.push(Problem::invalid(format!(
                "route {route} is retired and cannot be inserted"
            )));
        }
        Some(_) => {}
    }
    let version = sources.versions.get(request.route);
    if version.is_none() {
        problems.push(Problem::invalid(format!(
            "version {} of route {route} is not published",
            request.route.version
        )));
    }
    match (version, problems.is_empty()) {
        (Some(version), true) => Ok(version),
        _ => Err(problems),
    }
}

/// Every route node left out: the omitted ones and everything under them.
pub(crate) fn excluded_nodes(tree: &Tree, omit: &BTreeSet<NodeKey>) -> BTreeSet<NodeKey> {
    let mut excluded = omit.clone();
    for key in omit {
        excluded.extend(tree.descendants(key));
    }
    excluded
}

/// Every key the mutation names exists on its side, and the edges are well formed.
fn check_names(
    host: &Graph,
    route: &Graph,
    request: &Request<'_>,
    excluded: &BTreeSet<NodeKey>,
    problems: &mut Vec<Problem>,
) {
    if let Some(parent) = request.parent
        && host.nodes.get(parent).is_none()
    {
        problems.push(Problem::invalid("the parent is not in the graph").at(parent));
    }
    for (key, choice) in request.roles {
        if route.roles.get(key).is_none() {
            problems.push(Problem::invalid(format!("the route has no role {key}")));
        }
        if let RoleChoice::Existing(role) = choice
            && host.roles.get(role).is_none()
        {
            problems.push(Problem::invalid(format!("the graph has no role {role}")));
        }
    }
    for (key, choice) in request.kinds {
        if route.participation_kinds.get(key).is_none() {
            problems.push(Problem::invalid(format!(
                "the route has no participation kind {key}"
            )));
        }
        if let KindChoice::Existing(kind) = choice
            && host.participation_kinds.get(kind).is_none()
        {
            problems.push(Problem::invalid(format!(
                "the graph has no participation kind {kind}"
            )));
        }
    }
    for key in request.omit {
        if route.nodes.get(key).is_none() {
            problems.push(Problem::invalid(format!("the route has no node {key}")));
        }
    }
    for edge in request.edges {
        let ends = (&edge.node, &edge.requires);
        let ((EdgeEnd::Route(inside), EdgeEnd::Host(outside))
        | (EdgeEnd::Host(outside), EdgeEnd::Route(inside))) = ends
        else {
            problems.push(Problem::invalid(
                "an inserted edge joins one route node and one node of the graph",
            ));
            continue;
        };
        if route.nodes.get(inside).is_none() || excluded.contains(inside) {
            problems.push(Problem::invalid(format!(
                "the edge names route node {inside}, which is not inserted"
            )));
        }
        if host.nodes.get(outside).is_none() {
            problems.push(
                Problem::invalid("the edge names a node that is not in the graph").at(outside),
            );
        }
    }
}

/// `wanted`, or with the smallest numeric suffix not in `taken`; none when no suffix fits an id.
fn free_id(taken: &BTreeSet<Slug>, wanted: &Slug) -> Option<Slug> {
    if !taken.contains(wanted) {
        return Some(wanted.clone());
    }
    // Among `taken.len() + 1` suffixes one is free, unless the id with a suffix is too long.
    (2..).take(taken.len() + 1).find_map(|suffix| {
        let candidate: Slug = format!("{}-{suffix}", wanted.as_str()).parse().ok()?;
        (!taken.contains(&candidate)).then_some(candidate)
    })
}

/// B13 step 2: each route role mapped onto a graph role: the one named, else the graph's
/// with the same id and cardinality, else a new one minted from the insertion.
fn map_roles(
    host: &Graph,
    route: &Graph,
    request: &Request<'_>,
    problems: &mut Vec<Problem>,
) -> (BTreeMap<RoleKey, RoleKey>, Vec<Role<cairn_schema::KeyRefs>>) {
    let mut taken: BTreeSet<Slug> = host.roles.values().map(|role| role.id.clone()).collect();
    let mut mapped = BTreeMap::new();
    let mut pending = Vec::new();
    for role in route.roles.values() {
        let existing = match request.roles.get(&role.key) {
            Some(RoleChoice::Existing(key)) => host.roles.get(key).map(Some),
            Some(RoleChoice::Add) => Some(None),
            None => Some(default_role(host, route, role)),
        };
        match existing {
            Some(Some(held)) if held.multi != role.multi => {
                problems.push(Problem::invalid(format!(
                    "role {} is {} in the route and {} in the graph",
                    role.id,
                    cardinality(role.multi),
                    cardinality(held.multi)
                )));
            }
            Some(Some(held)) => {
                mapped.insert(role.key.clone(), held.key.clone());
            }
            Some(None) => {
                let key = mint::<RoleKey>(request.insertion, role.key.as_str());
                if host.roles.get(&key).is_some() || host.retired_keys.roles.contains(&key) {
                    problems.push(Problem::taken(key.as_str(), "role"));
                }
                let Some(id) = free_id(&taken, &role.id) else {
                    problems.push(Problem::invalid(format!(
                        "role {} has no free numeric suffix that fits an id",
                        role.id
                    )));
                    continue;
                };
                taken.insert(id.clone());
                mapped.insert(role.key.clone(), key.clone());
                pending.push((role, key, id));
            }
            // A named role the graph lacks was reported with the names.
            None => {}
        }
    }
    let added = pending
        .into_iter()
        .map(|(role, key, id)| {
            let includes: BTreeSet<RoleKey> = role
                .includes
                .iter()
                .filter_map(|included| mapped.get(included).cloned())
                .collect();
            Role {
                key,
                id,
                title: role.title.clone(),
                multi: role.multi,
                includes: cairn_schema::BoundedSet::new(includes).unwrap_or_default(),
            }
        })
        .collect();
    (mapped, added)
}

/// B13 step 2 for participation kinds, as for roles.
fn map_kinds(
    host: &Graph,
    route: &Graph,
    request: &Request<'_>,
    problems: &mut Vec<Problem>,
) -> (
    BTreeMap<KindKey, KindKey>,
    Vec<ParticipationKind<cairn_schema::KeyRefs>>,
) {
    let mut taken: BTreeSet<Slug> = host
        .participation_kinds
        .values()
        .map(|kind| kind.id.clone())
        .collect();
    taken.insert(cairn_schema::id::owner_kind_id());
    let mut mapped = BTreeMap::new();
    let mut added = Vec::new();
    for kind in route.participation_kinds.values() {
        let existing = match request.kinds.get(&kind.key) {
            Some(KindChoice::Existing(key)) => host.participation_kinds.get(key).map(Some),
            Some(KindChoice::Add) => Some(None),
            None => Some(default_kind(host, kind)),
        };
        match existing {
            Some(Some(held)) if held.multi != kind.multi => {
                problems.push(Problem::invalid(format!(
                    "participation kind {} is {} in the route and {} in the graph",
                    kind.id,
                    cardinality(kind.multi),
                    cardinality(held.multi)
                )));
            }
            Some(Some(held)) => {
                mapped.insert(kind.key.clone(), held.key.clone());
            }
            Some(None) => {
                let key = mint::<KindKey>(request.insertion, kind.key.as_str());
                if host.participation_kinds.get(&key).is_some()
                    || host.retired_keys.kinds.contains(&key)
                {
                    problems.push(Problem::taken(key.as_str(), "participation kind"));
                }
                let Some(id) = free_id(&taken, &kind.id) else {
                    problems.push(Problem::invalid(format!(
                        "participation kind {} has no free numeric suffix that fits an id",
                        kind.id
                    )));
                    continue;
                };
                taken.insert(id.clone());
                mapped.insert(kind.key.clone(), key.clone());
                added.push(ParticipationKind {
                    key,
                    id,
                    title: kind.title.clone(),
                    multi: kind.multi,
                });
            }
            None => {}
        }
    }
    (mapped, added)
}

fn cardinality(multi: bool) -> &'static str {
    if multi {
        "multi valued"
    } else {
        "single valued"
    }
}

/// The resource keys the graph holds on its nodes and in its notes and links.
fn held_resource_keys(host: &Graph) -> BTreeSet<AttachmentKey> {
    let resources = host
        .nodes
        .values()
        .flat_map(|node| node.resources.iter().map(|resource| resource.key.clone()));
    let annotations = host
        .state
        .annotations
        .values()
        .map(|note| note.body.key.clone());
    resources.chain(annotations).collect()
}

/// B13: the wiring. A route node that requires a graph node takes the edge on its copy;
/// a graph node that requires a route node gets the edge written on it.
fn wire(
    host: &Graph,
    request: &Request<'_>,
    nodes: &mut BTreeMap<NodeKey, Node<cairn_schema::KeyRefs>>,
    host_edges: &mut Vec<Edge>,
    problems: &mut Vec<Problem>,
) {
    let mut gained: BTreeMap<NodeKey, BTreeSet<NodeKey>> = BTreeMap::new();
    let edges: BTreeSet<&InsertedEdge> = request.edges.iter().collect();
    for edge in edges {
        match (&edge.node, &edge.requires) {
            (EdgeEnd::Route(inside), EdgeEnd::Host(outside)) => {
                gained
                    .entry(mint::<NodeKey>(request.insertion, inside.as_str()))
                    .or_default()
                    .insert(outside.clone());
            }
            (EdgeEnd::Host(outside), EdgeEnd::Route(inside)) => {
                host_edges.push(Edge {
                    node: outside.clone(),
                    requires: mint::<NodeKey>(request.insertion, inside.as_str()),
                });
            }
            // Reported with the names.
            _ => {}
        }
    }
    for (minted, outside) in gained {
        let Some(copy) = nodes.get_mut(&minted) else {
            continue;
        };
        let requires: BTreeSet<NodeKey> = copy
            .requires
            .as_set()
            .iter()
            .cloned()
            .chain(outside)
            .collect();
        match cairn_schema::BoundedSet::new(requires) {
            Ok(requires) => copy.requires = requires,
            Err(_) => problems.push(Problem::past(
                Limit::EdgeCountPerNode,
                Some(&minted),
                "past edge_count_per_node_max",
            )),
        }
    }
    let mut counts: BTreeMap<&NodeKey, usize> = BTreeMap::new();
    for edge in host_edges.iter() {
        *counts.entry(&edge.node).or_default() += 1;
    }
    for (node, added) in counts {
        let held = host.nodes.get(node).map_or(0, |found| found.requires.len());
        if Limit::EdgeCountPerNode.check(held + added).is_err() {
            problems.push(Problem::past(
                Limit::EdgeCountPerNode,
                Some(node),
                "past edge_count_per_node_max",
            ));
        }
    }
}

/// The limits the insertion could pass: the node count after it, and the roles and kinds it
/// adds.
fn limits(
    host: &Graph,
    nodes: &BTreeMap<NodeKey, Node<cairn_schema::KeyRefs>>,
    roles: &[Role<cairn_schema::KeyRefs>],
    kinds: &[ParticipationKind<cairn_schema::KeyRefs>],
    problems: &mut Vec<Problem>,
) {
    assert!(host.nodes.len() <= NODE_COUNT_MAX as usize);
    if Limit::NodeCount
        .check(host.nodes.len() + nodes.len())
        .is_err()
    {
        problems.push(Problem::past(
            Limit::NodeCount,
            None,
            "the graph would pass node_count_max with the insertion",
        ));
    }
    if Limit::RoleCount
        .check(host.roles.len() + roles.len())
        .is_err()
    {
        problems.push(Problem::past(
            Limit::RoleCount,
            None,
            "the insertion would add roles past role_count_max",
        ));
    }
    if Limit::KindCount
        .check(host.participation_kinds.len() + kinds.len())
        .is_err()
    {
        problems.push(Problem::past(
            Limit::KindCount,
            None,
            "the insertion would add participation kinds past kind_count_max",
        ));
    }
}

/// B13 steps 4 to 6: the records, in the order replay applies them: roles and kinds, the
/// nodes (and their initial states), the wiring written on graph nodes, and
/// the insertion.
fn writes(session: &Session<'_>, planned: Plan) -> Vec<Write> {
    let mut writes = Vec::new();
    writes.extend(
        planned
            .roles
            .into_iter()
            .map(|role| session.put(GraphRecord::Role(role))),
    );
    writes.extend(
        planned
            .kinds
            .into_iter()
            .map(|kind| session.put(GraphRecord::Kind(kind))),
    );
    for node in planned.nodes {
        let state = NodeState::initial(node.kind());
        let key = node.key.clone();
        writes.push(session.put(GraphRecord::Node(node)));
        writes.push(session.put(GraphRecord::NodeState { node: key, state }));
    }
    for edge in planned.host_edges {
        writes.push(session.put(GraphRecord::Edge(edge)));
    }
    writes
}
