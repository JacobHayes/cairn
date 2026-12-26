//! Expanding route includes (A21): a route group with `includes` names another route whose
//! latest published version is copied under that group when a journey starts, when a route is
//! inserted into a journey, or when a route version is validated on publish.
//!
//! Expansion runs an iterative worklist in deterministic tree order (no recursion), reusing
//! [`crate::insertion_plan::plan_insertion`] and [`crate::mutate::insertion::plan`] so role and
//! kind mapping, filling-decision omission, and key minting follow the one insertion rule.
//! Each include group derives a deterministic [`InsertionKey`] from its own (minted, when
//! nested) [`NodeKey`], so two branches that include the same route transitively never collide.
//!
//! Cost: bounded by `node_count_max` total nodes across all expansions; each step is one
//! insertion plan and one copy.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use cairn_schema::id::fnv1a_body;
use cairn_schema::limits::NODE_COUNT_MAX;
use cairn_schema::{
    Graph, GraphRecord, InsertionAsk, InsertionKey, KindChoice, KindKey, Lineage, NodeFieldValue,
    NodeKey, Payload, Prefixed, RoleChoice, RoleKey, RouteId, ViolationCode,
};

use crate::graph::Tree;
use crate::insertion_plan::plan_insertion;
use crate::mutate::insertion::{Problem, Request, Sources, plan};

/// A21: the deterministic insertion key derived from an include group's key. When an included
/// route itself contains an include group, its `group_key` is already minted for the enclosing
/// branch, so diamond transitive includes produce distinct insertion keys across every branch.
#[must_use]
pub(crate) fn include_insertion_key(group_key: &NodeKey) -> InsertionKey {
    let body = fnv1a_body(&[b"include", &[0], group_key.as_str().as_bytes()]);
    match InsertionKey::from_body(&body) {
        Ok(key) => key,
        Err(error) => unreachable!("a minted insertion key body is a slug: {error}"),
    }
}

/// Include groups of `graph`, in deterministic tree order (sorted by path, falling back to key).
#[must_use]
pub(crate) fn include_groups(graph: &Graph, root_route: &RouteId) -> Vec<(NodeKey, Vec<RouteId>)> {
    let tree = Tree::build(graph);
    let mut groups: Vec<_> = graph
        .nodes
        .values()
        .filter(|node| node.payload.includes().is_some())
        .map(|node| node.key.clone())
        .collect();
    groups.sort_by(|left, right| {
        tree.path(left)
            .cmp(&tree.path(right))
            .then_with(|| left.cmp(right))
    });
    groups
        .into_iter()
        .map(|key| (key, vec![root_route.clone()]))
        .collect()
}

/// Whether `graph` holds any group with `includes` set.
#[must_use]
pub(crate) fn has_includes(graph: &Graph) -> bool {
    graph
        .nodes
        .values()
        .any(|node| node.payload.includes().is_some())
}

/// A21: iteratively expands every include group starting from `start`, mutating `working` in
/// place and returning the graph records that carry out the expansion (cleared `includes` on
/// each expanded group, added roles and kinds, and copied nodes).
///
/// Problems are anchored at the outermost include group that triggered the expansion so their
/// paths resolve in the outer graph.
pub(crate) fn expand(
    working: &mut Graph,
    sources: &Sources<'_>,
    start: &[(NodeKey, Vec<RouteId>)],
) -> Result<Vec<GraphRecord>, Vec<Problem>> {
    // Each entry: (group_key in `working`, anchor_group in the outer graph, include chain).
    let mut worklist: VecDeque<(NodeKey, NodeKey, Vec<RouteId>)> = start
        .iter()
        .map(|(key, chain)| (key.clone(), key.clone(), chain.clone()))
        .collect();
    let mut records = Vec::new();
    let mut problems = Vec::new();

    while let Some((group_key, anchor_group, chain)) = worklist.pop_front() {
        assert!(
            worklist.len() <= NODE_COUNT_MAX as usize,
            "include expansion worklist never exceeds node_count_max"
        );
        let Some(route_id) = working
            .nodes
            .get(&group_key)
            .and_then(|node| node.payload.includes().cloned())
        else {
            continue;
        };

        let (route, lineage, version) =
            match resolve_target(sources, &route_id, &anchor_group, &chain) {
                Ok(target) => target,
                Err(problem) => {
                    problems.push(problem);
                    continue;
                }
            };
        let planned = match plan_for_group(working, sources, &group_key, &lineage, &version.graph) {
            Ok(planned) => planned,
            Err(sub_problems) => {
                for mut problem in sub_problems {
                    if problem.code == ViolationCode::InsertionInvalid {
                        problem.code = ViolationCode::IncludeInvalid;
                    }
                    problem.node = Some(anchor_group.clone());
                    problem.message = format!(
                        "including {} version {}: {}",
                        route.header.name, lineage.version, problem.message
                    );
                    problems.push(problem);
                }
                continue;
            }
        };
        let nested = apply_planned(working, &group_key, planned, &mut records);
        if !nested.is_empty() {
            let mut next_chain = chain;
            next_chain.push(route_id);
            // Push in reverse tree order to the front so expansion walks DFS pre-order:
            // each branch's nested includes expand before the next sibling.
            for child_group in nested.into_iter().rev() {
                worklist.push_front((child_group, anchor_group.clone(), next_chain.clone()));
            }
        }
    }

    if !problems.is_empty() {
        return Err(problems);
    }
    Ok(records)
}

/// Checks cycles first, then resolves the included route's header and latest published version.
fn resolve_target<'a>(
    sources: &'a Sources<'a>,
    route_id: &RouteId,
    anchor_group: &NodeKey,
    chain: &[RouteId],
) -> Result<
    (
        &'a cairn_schema::Route,
        Lineage,
        &'a cairn_schema::RouteVersion,
    ),
    Problem,
> {
    if chain.contains(route_id) {
        let cycle = chain
            .iter()
            .chain(std::iter::once(route_id))
            .map(RouteId::as_str)
            .collect::<Vec<_>>()
            .join(" includes ");
        return Err(Problem {
            code: ViolationCode::IncludeCycle,
            node: Some(anchor_group.clone()),
            limit: None,
            message: format!("include cycle: {cycle}"),
        });
    }
    let Some(route) = sources.routes.get(route_id) else {
        return Err(Problem {
            code: ViolationCode::IncludeInvalid,
            node: Some(anchor_group.clone()),
            limit: None,
            message: format!("included route {route_id} does not exist"),
        });
    };
    if route.header.retired {
        return Err(Problem {
            code: ViolationCode::IncludeInvalid,
            node: Some(anchor_group.clone()),
            limit: None,
            message: format!(
                "included route {} ({route_id}) is retired and cannot be included",
                route.header.name
            ),
        });
    }
    let Some(latest) = route.versions.iter().next_back().copied() else {
        return Err(Problem {
            code: ViolationCode::IncludeInvalid,
            node: Some(anchor_group.clone()),
            limit: None,
            message: format!(
                "included route {} ({route_id}) has no published version",
                route.header.name
            ),
        });
    };
    let lineage = Lineage {
        route: route_id.clone(),
        version: latest,
    };
    let Some(version) = sources.versions.get(&lineage) else {
        return Err(Problem {
            code: ViolationCode::IncludeInvalid,
            node: Some(anchor_group.clone()),
            limit: None,
            message: format!(
                "version {latest} of included route {} ({route_id}) was not loaded",
                route.header.name
            ),
        });
    };
    Ok((route, lineage, version))
}

/// Plans inserting `route_graph` under `group_key` using `plan_insertion`'s default choices.
fn plan_for_group(
    working: &Graph,
    sources: &Sources<'_>,
    group_key: &NodeKey,
    lineage: &Lineage,
    route_graph: &Graph,
) -> Result<crate::mutate::insertion::Plan, Vec<Problem>> {
    let insertion_plan = plan_insertion(working, route_graph, &InsertionAsk::default());
    let roles: BTreeMap<RoleKey, RoleChoice> = insertion_plan
        .roles
        .iter()
        .map(|row| {
            let key: RoleKey = row
                .key
                .parse()
                .unwrap_or_else(|error| unreachable!("a route role key parses: {error}"));
            let choice = match &row.existing {
                Some(existing) => RoleChoice::Existing(
                    existing
                        .parse()
                        .unwrap_or_else(|error| unreachable!("a host role key parses: {error}")),
                ),
                None => RoleChoice::Add,
            };
            (key, choice)
        })
        .collect();
    let kinds: BTreeMap<KindKey, KindChoice> = insertion_plan
        .kinds
        .iter()
        .map(|row| {
            let key: KindKey = row
                .key
                .parse()
                .unwrap_or_else(|error| unreachable!("a route kind key parses: {error}"));
            let choice = match &row.existing {
                Some(existing) => KindChoice::Existing(
                    existing
                        .parse()
                        .unwrap_or_else(|error| unreachable!("a host kind key parses: {error}")),
                ),
                None => KindChoice::Add,
            };
            (key, choice)
        })
        .collect();
    let omit: BTreeSet<NodeKey> = insertion_plan.omit.into_iter().collect();
    let insertion_key = include_insertion_key(group_key);
    let request = Request {
        insertion: &insertion_key,
        route: lineage,
        parent: Some(group_key),
        root_id: None,
        root_title: None,
        roles: &roles,
        kinds: &kinds,
        omit: &omit,
        edges: &[],
    };
    plan(working, sources, &request)
}

/// Applies `planned` to `working`, appends its records to `records`, and returns any nested
/// include groups brought in by the copy in deterministic tree order.
fn apply_planned(
    working: &mut Graph,
    group_key: &NodeKey,
    planned: crate::mutate::insertion::Plan,
    records: &mut Vec<GraphRecord>,
) -> Vec<NodeKey> {
    if let Some(mut cleared) = working.nodes.get(group_key).cloned() {
        if let Payload::Group(group) = &mut cleared.payload {
            group.includes = None;
        }
        // intentional-discard: replacing existing node in working copy; prior entry unused
        let _ = working.nodes.put(cleared);
    }
    records.push(GraphRecord::NodeField {
        node: group_key.clone(),
        value: NodeFieldValue::Includes(None),
    });
    for role in planned.roles {
        // intentional-discard: inserting planned role into working copy; prior entry unused
        let _ = working.roles.put(role.clone());
        records.push(GraphRecord::Role(role));
    }
    for kind in planned.kinds {
        // intentional-discard: inserting planned kind into working copy; prior entry unused
        let _ = working.participation_kinds.put(kind.clone());
        records.push(GraphRecord::Kind(kind));
    }
    let mut nested = Vec::new();
    for node in planned.nodes {
        if node.payload.includes().is_some() {
            nested.push(node.key.clone());
        }
        // intentional-discard: inserting planned node into working copy; prior entry unused
        let _ = working.nodes.put(node.clone());
        records.push(GraphRecord::Node(node));
    }
    if !nested.is_empty() {
        let tree = Tree::build(working);
        nested.sort_by(|left, right| {
            tree.path(left)
                .cmp(&tree.path(right))
                .then_with(|| left.cmp(right))
        });
    }
    nested
}
