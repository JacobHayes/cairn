//! Planning a route change from the graph it should become (A11, A13, B8): the mutations that
//! turn a route's latest version into an imported file's graph, or a saved journey's
//! structure. A node the target keeps by key is replaced when it differs, one it lacks is
//! removed with everything its removal names, and the rest are added; roles and kinds follow
//! the same rule, and every removal retires its key, so the version that applies the plan
//! carries the history the route had.
//!
//! Cost: one pass over each graph's nodes, roles, and kinds, O(n log n), and one removal
//! index over the graph the removals read, O(n log n + edges).

use std::collections::BTreeSet;

use cairn_schema::{Mutation, NodeKey};

use crate::edit::full_removals;
use crate::graph::{Document, Tree};

// PRD: A11, A13, B8.
/// The mutations that build `target` in a route whose latest version is `base`: the changes
/// from `base` to `target` (all of its structure for a route with no version yet), in an order a patch accepts (replacements before the removals that read them,
/// removals of roles and kinds before the roles and kinds that replace them, roles and kinds
/// before the nodes that name them).
#[must_use]
pub fn plan(base: Option<&Document>, target: &Document) -> Vec<Mutation> {
    let empty = Document::default();
    let base = base.unwrap_or(&empty);
    let mut mutations = declared(base, target);
    let tree = Tree::build(target);
    let mut nodes: Vec<_> = target.nodes.values().collect();
    nodes.sort_by_key(|node| tree.path(&node.key));
    let kept = |node: &&cairn_schema::Node<cairn_schema::KeyRefs>| base.nodes.get(&node.key);
    let replaced: Vec<_> = nodes
        .iter()
        .filter(|node| kept(node).is_some_and(|held| held != **node))
        .collect();
    mutations.extend(replaced.iter().map(|node| Mutation::ReplaceNode {
        node: (***node).clone(),
    }));
    mutations.extend(removals(base, target, &replaced));
    mutations.extend(
        nodes
            .iter()
            .filter(|node| kept(node).is_none())
            .map(|node| Mutation::AddNode {
                node: (*node).clone(),
            }),
    );
    mutations
}

/// The roles and kinds `target` removes, adds or edits, and its default owner.
fn declared(base: &Document, target: &Document) -> Vec<Mutation> {
    let mut roles: Vec<_> = target.roles.values().collect();
    roles.sort_by(|left, right| left.id.cmp(&right.id));
    let mut kinds: Vec<_> = target.participation_kinds.values().collect();
    kinds.sort_by(|left, right| left.id.cmp(&right.id));
    // Removals first, so a role or kind that replaces another never counts beside it.
    let mut mutations: Vec<Mutation> = base
        .roles
        .values()
        .filter(|role| target.roles.get(&role.key).is_none())
        .map(|role| Mutation::RemoveRole {
            role: role.key.clone(),
        })
        .collect();
    mutations.extend(
        base.participation_kinds
            .values()
            .filter(|kind| target.participation_kinds.get(&kind.key).is_none())
            .map(|kind| Mutation::RemoveParticipationKind {
                kind: kind.key.clone(),
            }),
    );
    for role in roles {
        match base.roles.get(&role.key) {
            None => mutations.push(Mutation::AddRole { role: role.clone() }),
            Some(held) if held != role => mutations.push(Mutation::EditRole { role: role.clone() }),
            Some(_) => {}
        }
    }
    for kind in kinds {
        match base.participation_kinds.get(&kind.key) {
            None => mutations.push(Mutation::AddParticipationKind { kind: kind.clone() }),
            Some(held) if held != kind => {
                mutations.push(Mutation::EditParticipationKind { kind: kind.clone() });
            }
            Some(_) => {}
        }
    }
    if target.default_owner != base.default_owner {
        mutations.push(Mutation::SetDefaultOwner {
            role: target.default_owner.clone(),
        });
    }
    mutations
}

/// The removal of every node of `base` that `target` leaves out, each topmost one with its
/// subtree, read from `base` as the replacements before them leave it.
fn removals(
    base: &Document,
    target: &Document,
    replaced: &[&&cairn_schema::Node<cairn_schema::KeyRefs>],
) -> Vec<Mutation> {
    let gone: BTreeSet<&NodeKey> = base
        .nodes
        .as_map()
        .keys()
        .filter(|key| target.nodes.get(key).is_none())
        .collect();
    let topmost: Vec<NodeKey> = gone
        .iter()
        .filter(|key| {
            base.nodes
                .get(key)
                .and_then(|node| node.parent.as_ref())
                .is_none_or(|parent| !gone.contains(parent))
        })
        .map(|key| (*key).clone())
        .collect();
    if topmost.is_empty() {
        return Vec::new();
    }
    let mut current = base.clone();
    for node in replaced {
        assert!(
            current.nodes.put((***node).clone()).is_ok(),
            "a replacement keeps the node count"
        );
    }
    full_removals(&current, &topmost)
        .into_iter()
        .map(|removal| Mutation::RemoveNode { removal })
        .collect()
}
