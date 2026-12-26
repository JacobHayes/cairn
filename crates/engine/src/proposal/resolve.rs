//! Resolving a proposal (C14, I6; B8): the mutations it was drafted with, rewritten by the
//! save-as-route choices (nodes excluded with their subtrees, explicit identities mapped to
//! roles). Only an item that still needs a choice blocks; everything else the items say is
//! ordinary mutations, so apply runs them like any patch's and validates the result strictly.
//!
//! Cost: one pass over the mutations and one over the items, with a parent walk per
//! node for exclusions, O((m + i) log n + n x depth).

use std::collections::{BTreeMap, BTreeSet};

use cairn_schema::{
    IdentityKey, Mutation, NodeFieldValue, NodeKey, ParticipationMapping, ParticipationSource,
    Participations, ProposalDraft, ReviewItem, RoleKey, UnresolvedItem, UnresolvedReason,
};

use crate::edit::{add_requirement, full_removals};
use crate::graph::Document;

/// A proposal's mutations with its items' choices applied, and the items that still need a
/// choice (their effect left out).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Resolved {
    /// The mutations, in the order they apply.
    pub mutations: Vec<Mutation>,
    /// Items that block apply, in item order.
    pub unresolved: Vec<UnresolvedItem>,
}

/// C14, I6: the mutations a proposal applies once every item that needs a choice has one, to a
/// destination whose graph is `base` (the route's latest version; none for any other).
///
/// # Errors
///
/// Every item that still needs a choice, or whose choice it does not offer.
pub fn resolve(
    draft: &ProposalDraft,
    base: Option<&Document>,
) -> Result<Vec<Mutation>, Vec<UnresolvedItem>> {
    let resolved = resolve_partial(draft, base);
    if resolved.unresolved.is_empty() {
        Ok(resolved.mutations)
    } else {
        Err(resolved.unresolved)
    }
}

/// Resolves what can be resolved, leaving out the effect of each item that cannot, for a
/// preview of a proposal still under review. A node the reviewer excludes that `base` already
/// holds is removed with its subtree, so the version the proposal publishes leaves it out.
#[must_use]
pub fn resolve_partial(draft: &ProposalDraft, base: Option<&Document>) -> Resolved {
    let mut unresolved = Vec::new();
    let mut mapping = Mapping::of(draft, base, &mut unresolved);
    let excluded = excluded(draft, base);
    let mut mutations: Vec<Mutation> = draft
        .mutations
        .as_slice()
        .iter()
        .filter_map(|mutation| rewrite(mutation, &excluded, &mapping, &mut unresolved))
        .collect();
    // A role a mapping creates exists only here, so an edit the proposal holds of it is the
    // role as it is created, not a change to a role the route has.
    mutations.retain(|mutation| match mutation {
        Mutation::EditRole { role } if mapping.new_roles.contains_key(&role.key) => {
            mapping.new_roles.insert(role.key.clone(), role.clone());
            false
        }
        _ => true,
    });
    mutations.extend(
        mapping
            .new_roles
            .values()
            .cloned()
            .map(|role| Mutation::AddRole { role }),
    );
    if let Some(base) = base {
        remap_held(base, &mapping, &excluded, &mut mutations, &mut unresolved);
        remove_excluded(draft, base, &mut mutations);
    }
    unresolved.sort();
    unresolved.dedup();
    Resolved {
        mutations,
        unresolved,
    }
}

fn blocked(index: usize, reason: UnresolvedReason) -> UnresolvedItem {
    UnresolvedItem {
        item: u32::try_from(index).unwrap_or(u32::MAX),
        reason,
    }
}

/// B8: each explicit identity's role (none when dropped), the roles mappings create, and the
/// item that maps each identity.
#[derive(Default)]
struct Mapping {
    roles: BTreeMap<IdentityKey, Option<RoleKey>>,
    items: BTreeMap<IdentityKey, usize>,
    new_roles: BTreeMap<RoleKey, cairn_schema::Role<cairn_schema::KeyRefs>>,
}

impl Mapping {
    fn of(
        draft: &ProposalDraft,
        base: Option<&Document>,
        unresolved: &mut Vec<UnresolvedItem>,
    ) -> Self {
        // The owner the draft sets, else the one the route already has: a plan sets it only
        // when it changes.
        let set = draft
            .mutations
            .as_slice()
            .iter()
            .rev()
            .find_map(|mutation| match mutation {
                Mutation::SetDefaultOwner { role } => Some(role.clone()),
                _ => None,
            });
        let default_owner = match set {
            Some(role) => role,
            None => base.and_then(|base| base.default_owner.clone()),
        };
        let mut mapping = Mapping::default();
        for (index, item) in draft.items.as_slice().iter().enumerate() {
            let ReviewItem::Participation {
                identity,
                mapping: chosen,
                ..
            } = item
            else {
                continue;
            };
            mapping.items.insert(identity.clone(), index);
            let role = match chosen {
                None => {
                    unresolved.push(blocked(index, UnresolvedReason::NoChoice));
                    continue;
                }
                Some(ParticipationMapping::Drop) => None,
                Some(ParticipationMapping::Role(role)) => Some(role.clone()),
                Some(ParticipationMapping::NewRole(role)) => {
                    mapping.new_roles.insert(role.key.clone(), role.clone());
                    Some(role.key.clone())
                }
                Some(ParticipationMapping::DefaultOwner) => {
                    if default_owner.is_none() {
                        unresolved.push(blocked(index, UnresolvedReason::NoDefaultOwner));
                        continue;
                    }
                    default_owner.clone()
                }
            };
            mapping.roles.insert(identity.clone(), role);
        }
        mapping
    }

    /// B8: a participation naming explicit identities becomes the one role they map to, or
    /// goes when all are dropped. Identities mapped to different roles leave it as it is and
    /// block their items; so does an identity with no choice yet.
    fn participations(
        &self,
        participations: &Participations<cairn_schema::KeyRefs>,
        unresolved: &mut Vec<UnresolvedItem>,
    ) -> Participations<cairn_schema::KeyRefs> {
        let mut rewritten = participations.as_map().clone();
        for (kind, source) in participations.as_map() {
            let ParticipationSource::Identities(identities) = source else {
                continue;
            };
            let mapped: Option<BTreeSet<&RoleKey>> = identities
                .iter()
                .map(|identity| self.roles.get(identity).map(Option::as_ref))
                .collect::<Option<Vec<_>>>()
                .map(|roles| roles.into_iter().flatten().collect());
            match mapped {
                None => {}
                Some(roles) if roles.is_empty() => {
                    rewritten.remove(kind);
                }
                Some(roles) if roles.len() == 1 => {
                    let role = roles.into_iter().next().cloned();
                    if let Some(role) = role {
                        rewritten.insert(kind.clone(), ParticipationSource::Role(role));
                    }
                }
                Some(_) => unresolved.extend(
                    identities
                        .iter()
                        .filter_map(|identity| self.items.get(identity))
                        .map(|index| blocked(*index, UnresolvedReason::MixedMapping)),
                ),
            }
        }
        match Participations::try_from(rewritten) {
            Ok(participations) => participations,
            Err(error) => unreachable!("rewriting never adds a kind: {error}"),
        }
    }
}

/// Where the removals of nodes go among `mutations`: after the last replacement or parent
/// move, else before the first addition, else last.
fn replacements_end(mutations: &[Mutation]) -> usize {
    mutations
        .iter()
        .rposition(|mutation| {
            matches!(
                mutation,
                Mutation::ReplaceNode { .. }
                    | Mutation::SetNodeField {
                        value: NodeFieldValue::Parent(_),
                        ..
                    }
            )
        })
        .map(|last| last + 1)
        .or_else(|| {
            mutations
                .iter()
                .position(|mutation| matches!(mutation, Mutation::AddNode { .. }))
        })
        .unwrap_or(mutations.len())
}

/// B8: a node `base` holds that the proposal does not add or replace, naming an identity the
/// review maps, has its participations set to the mapping, so a choice reaches every holder of
/// the identity and not only the nodes the proposal changes. Only participations are written,
/// so another change the proposal holds to the node stays. An excluded node goes with its
/// participations, so it is skipped: its mapping blocks nothing.
fn remap_held(
    base: &Document,
    mapping: &Mapping,
    excluded: &BTreeSet<NodeKey>,
    mutations: &mut Vec<Mutation>,
    unresolved: &mut Vec<UnresolvedItem>,
) {
    if mapping.items.is_empty() {
        return;
    }
    let touched: BTreeSet<NodeKey> = mutations
        .iter()
        .filter_map(|mutation| match mutation {
            Mutation::AddNode { node } | Mutation::ReplaceNode { node } => Some(node.key.clone()),
            _ => None,
        })
        .collect();
    let mut gone = BTreeSet::new();
    for mutation in mutations.iter() {
        if let Mutation::RemoveNode { removal } = mutation {
            gone.extend(removal.nodes().cloned());
        }
    }
    let mut changes: Vec<Mutation> = Vec::new();
    for node in base.nodes.values().filter(|node| {
        !touched.contains(&node.key) && !gone.contains(&node.key) && !excluded.contains(&node.key)
    }) {
        let participations = mapping.participations(&node.participations, unresolved);
        let held = node.participations.as_map();
        let rewritten = participations.as_map();
        for kind in held.keys().filter(|kind| !rewritten.contains_key(*kind)) {
            changes.push(Mutation::ClearParticipation {
                node: node.key.clone(),
                kind: kind.clone(),
            });
        }
        for (kind, source) in rewritten {
            if held.get(kind) != Some(source) {
                changes.push(Mutation::SetParticipation {
                    node: node.key.clone(),
                    kind: kind.clone(),
                    source: source.clone(),
                });
            }
        }
    }
    // Before any participation edit the proposal holds, so an edit made after the mapping
    // applies is not written over by it.
    let at = mutations
        .iter()
        .position(|mutation| {
            matches!(
                mutation,
                Mutation::SetParticipation { .. } | Mutation::ClearParticipation { .. }
            )
        })
        .map_or_else(
            || replacements_end(mutations),
            |first| first.min(replacements_end(mutations)),
        );
    mutations.splice(at..at, changes);
}

/// B8: the removal of each excluded node `base` holds, with its subtree, in the mutations: one
/// set of removals read from `base` as the replacements before them leave it, in place of the
/// removals the proposal drafted, placed after the replacements they read, so every one names
/// what the graph holds when it applies.
fn remove_excluded(draft: &ProposalDraft, base: &Document, mutations: &mut Vec<Mutation>) {
    // Every node the route holds under an excluded one, as the proposal places them, including
    // a held node moved into an excluded group the proposal adds.
    let roots: BTreeSet<NodeKey> = excluded(draft, Some(base))
        .into_iter()
        .filter(|node| base.nodes.get(node).is_some())
        .collect();
    if roots.is_empty() {
        return;
    }
    let mut gone = roots;
    for mutation in mutations.iter() {
        if let Mutation::RemoveNode { removal } = mutation {
            gone.extend(removal.nodes().cloned());
        }
    }
    mutations.retain(|mutation| !matches!(mutation, Mutation::RemoveNode { .. }));
    let at = replacements_end(mutations);
    let mut current = base.clone();
    for mutation in mutations.iter().take(at) {
        match mutation {
            Mutation::ReplaceNode { node } => assert!(
                current.nodes.put(node.clone()).is_ok(),
                "a replacement keeps the node count"
            ),
            Mutation::SetNodeField {
                node,
                value: value @ NodeFieldValue::Parent(_),
            } => {
                if let Some(mut moved) = current.nodes.get(node).cloned() {
                    assert!(
                        value.clone().write(&mut moved),
                        "a parent write always applies"
                    );
                    assert!(
                        current.nodes.put(moved).is_ok(),
                        "a parent move keeps the node count"
                    );
                }
            }
            Mutation::AddEdge { edge } => {
                if let Some(mut holder) = current.nodes.get(&edge.node).cloned() {
                    // intentional-discard: idempotent edge addition; whether already present is unused
                    let _ = add_requirement(&mut holder, &edge.requires);
                    assert!(
                        current.nodes.put(holder).is_ok(),
                        "an edge write keeps the node count"
                    );
                }
            }
            _ => {}
        }
    }
    let topmost: Vec<NodeKey> = gone
        .iter()
        .filter(|key| {
            current
                .nodes
                .get(key)
                .and_then(|node| node.parent.as_ref())
                .is_none_or(|parent| !gone.contains(parent))
        })
        .cloned()
        .collect();
    let removals = full_removals(&current, &topmost)
        .into_iter()
        .map(|removal| Mutation::RemoveNode { removal });
    mutations.splice(at..at, removals);
}

/// B8: the nodes that an excluded node holds in the structure the proposal leaves, `base`'s
/// nodes as the proposal's additions and replacements place them, by the parents they name.
fn excluded(draft: &ProposalDraft, base: Option<&Document>) -> BTreeSet<NodeKey> {
    let roots: BTreeSet<&NodeKey> = draft
        .items
        .as_slice()
        .iter()
        .filter_map(|item| match item {
            ReviewItem::Exclusion {
                node,
                excluded: true,
            } => Some(node),
            _ => None,
        })
        .collect();
    if roots.is_empty() {
        return BTreeSet::new();
    }
    let mut parents: BTreeMap<&NodeKey, Option<&NodeKey>> = base.map_or_default(|base| {
        base.nodes
            .values()
            .map(|node| (&node.key, node.parent.as_ref()))
            .collect()
    });
    parents.extend(
        draft
            .mutations
            .as_slice()
            .iter()
            .filter_map(|mutation| match mutation {
                Mutation::AddNode { node } | Mutation::ReplaceNode { node } => {
                    Some((&node.key, node.parent.as_ref()))
                }
                Mutation::SetNodeField {
                    node,
                    value: NodeFieldValue::Parent(parent),
                } => Some((node, parent.as_ref())),
                _ => None,
            }),
    );
    let mut found = BTreeSet::new();
    for start in parents.keys() {
        let mut at = Some(*start);
        // A parent chain is at most the node count long, even through a cycle of parents.
        for _ in 0..=parents.len() {
            let Some(key) = at else { break };
            if roots.contains(key) {
                found.insert((*start).clone());
                break;
            }
            at = parents.get(key).copied().flatten();
        }
    }
    found
}

/// A drafted mutation as the save-as-route choices leave it: an excluded node is not added or replaced,
/// edges into one are dropped, and explicit identities become roles.
fn rewrite(
    mutation: &Mutation,
    excluded: &BTreeSet<NodeKey>,
    mapping: &Mapping,
    unresolved: &mut Vec<UnresolvedItem>,
) -> Option<Mutation> {
    let (Mutation::AddNode { node } | Mutation::ReplaceNode { node }) = mutation else {
        return Some(mutation.clone());
    };
    if excluded.contains(&node.key) {
        return None;
    }
    let mut node = node.clone();
    if !excluded.is_empty() {
        let kept: Vec<NodeKey> = node
            .requires
            .iter()
            .filter(|key| !excluded.contains(*key))
            .cloned()
            .collect();
        node.requires = match cairn_schema::BoundedSet::new(kept) {
            Ok(requires) => requires,
            Err(error) => unreachable!("a subset stays within its bound: {error}"),
        };
    }
    if !mapping.roles.is_empty() || !mapping.items.is_empty() {
        node.participations = mapping.participations(&node.participations, unresolved);
    }
    Some(match mutation {
        Mutation::ReplaceNode { .. } => Mutation::ReplaceNode { node },
        _ => Mutation::AddNode { node },
    })
}

/// The node an item is about, for locating a violation.
#[must_use]
pub(crate) fn item_node(item: &ReviewItem) -> Option<&NodeKey> {
    match item {
        ReviewItem::Exclusion { node, .. } => Some(node),
        ReviewItem::Participation { .. }
        | ReviewItem::SavedFrom { .. }
        | ReviewItem::Cascade { .. }
        | ReviewItem::Violation { .. } => None,
    }
}
