//! Every graph the patch wrote holds the graph invariants (PRD Invariants: graph and
//! journey), its plan layer's included (F5): the patch's journey, and any route version it
//! published.

use cairn_schema::{GraphId, Lineage, NodeField, PatchTarget, Subject};

use super::Check;
use crate::graph::Tree;
use crate::validate::GraphCheck;

/// The graphs a patch may have written.
pub(super) fn written(check: &Check<'_, '_>) -> Vec<GraphId> {
    let session = check.session;
    let candidate = &session.candidate;
    let mut graphs = Vec::new();
    match &session.patch.target {
        PatchTarget::Journey(id) if candidate.journeys.contains_key(id) => {
            graphs.push(GraphId::Journey(id.clone()));
        }
        PatchTarget::Route(_) => {
            graphs.extend(session.published.iter().map(|Lineage { route, version }| {
                GraphId::RouteVersion {
                    route: route.clone(),
                    version: *version,
                }
            }));
        }
        PatchTarget::Journey(_) | PatchTarget::Deployment | PatchTarget::Proposal { .. } => {}
    }
    graphs
}

/// Runs the graph stages on each graph written.
pub(super) fn check(check: &mut Check<'_, '_>) {
    for id in written(check) {
        let document = check.session.candidate.graph(&id);
        assert!(
            document.is_some(),
            "only graphs that exist are listed as written"
        );
        let Some(document) = document else {
            continue;
        };
        let tree = Tree::build(document);
        let graph = GraphCheck {
            document,
            tree: &tree,
            journey: matches!(id, GraphId::Journey(_)),
        };
        let deployment = &check.session.candidate.deployment;
        let found_before = check.violations.len();
        crate::validate::with_plan(&graph, deployment, &mut check.violations);
        if matches!(id, GraphId::Journey(_)) && check.violations.len() > found_before {
            check.journey_valid = false;
        }
        // A21: if a published route version holds any include group and the base graph itself
        // passed validation, expand its includes on a clone and validate the expanded graph so
        // any route version that publishes can start a journey.
        if let GraphId::RouteVersion { route, .. } = &id
            && check.violations.len() == found_before
            && crate::compose::has_includes(document)
        {
            check_route_includes(check, route, document, &tree);
        }
    }
}

/// A21: expands a route version's includes on a clone and validates the expanded graph, anchoring
/// any violations on copied nodes to their enclosing include group in the outer route.
fn check_route_includes(
    check: &mut Check<'_, '_>,
    route: &cairn_schema::RouteId,
    document: &cairn_schema::Graph,
    tree: &Tree,
) {
    let deployment = &check.session.candidate.deployment;
    let mut working = document.clone();
    let sources = crate::mutate::insertion::Sources {
        routes: &check.session.candidate.routes,
        versions: &check.session.candidate.versions,
    };
    let start = crate::compose::include_groups(&working, route);
    match crate::compose::expand(&mut working, &sources, &start) {
        Ok(_) => {
            let expanded_tree = Tree::build(&working);
            let expanded_check = GraphCheck {
                document: &working,
                tree: &expanded_tree,
                journey: false,
            };
            let mut expanded_violations = Vec::new();
            crate::validate::with_plan(&expanded_check, deployment, &mut expanded_violations);
            for mut found in expanded_violations {
                if let Some(Subject::Node(node_key)) = &found.at.subject
                    && document.nodes.get(node_key).is_none()
                    && let Some(anchor) = anchor_group(&working, document, node_key)
                {
                    found.at.subject = Some(Subject::Node(anchor.clone()));
                    found.at.path = tree.path(&anchor).cloned();
                }
                check.violations.push(found);
            }
        }
        Err(problems) => {
            for problem in problems {
                let mut found = crate::validate::violation(problem.code, problem.message);
                found.limit = problem.limit;
                if let Some(node) = problem.node {
                    found.at.path = tree.path(&node).cloned();
                    found.at.subject = Some(Subject::Node(node));
                    found.at.field = Some(NodeField::Includes);
                }
                check.violations.push(found);
            }
        }
    }
}

/// Walks parents of `node_key` in `expanded` until it reaches a node in `base` (the include group).
fn anchor_group(
    expanded: &cairn_schema::Graph,
    base: &cairn_schema::Graph,
    node_key: &cairn_schema::NodeKey,
) -> Option<cairn_schema::NodeKey> {
    let mut current = Some(node_key);
    for _ in 0..=cairn_schema::limits::CONTAINMENT_DEPTH_MAX + 2 {
        let key = current?;
        if base.nodes.get(key).is_some() {
            return Some(key.clone());
        }
        current = expanded
            .nodes
            .get(key)
            .and_then(|node| node.parent.as_ref());
    }
    None
}
