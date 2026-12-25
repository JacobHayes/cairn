//! Pass 3, participation (E1, E2, E3, E5, B10; ARCHITECTURE, Read path: derive). Each
//! node's effective participation of each kind resolves in E2's order: explicit identities on
//! the node, then its own role reference, then the nearest declaring ancestor's value, then
//! `default_owner` (owner only), then none. An explicit empty list is "none" and stops
//! inheritance. Multi-valued kinds replace at the nearest declaring level; nothing unions.
//!
//! Live, not copied: a node records only where its value resolves (explicit identities on
//! some node, or a role), and identities are read through that source, so a role's members
//! changing re-derives every participation that reaches it while explicit ones stay (E5).
//! A role's members are its filling decision's answer while that answer is in effect
//! (decided and relevant, E3), else its direct fill; identities resolve through aliases (E6).
//! A node whose owner resolves to no one is `unassigned` (E1). The membership-loss flag
//! (B10) marks a node holding one explicit identity for a kind whose inherited value would be
//! a role that identity has left: the per-member breakdown's seeding identity is gone.
//!
//! Cost at `node_count_max` (2,000 nodes, 33 kinds with `owner`, 32 roles of up to 100
//! identities, each including at most 32 roles): one walk down the tree, one resolution record
//! per node and kind (66,000, a few megabytes), role own members resolved once per role (3,200
//! identities) and unioned one level deep (at most 32 x 32 x 100), and each explicit list
//! resolved once; no identity list is copied per node.

use std::collections::{BTreeMap, BTreeSet};

use cairn_schema::{
    AnswerValue, Deployment, IdentityKey, KindKey, NodeKey, ParticipationOrigin,
    ParticipationSource, RoleKey,
};

use super::relevance::Relevances;
use crate::graph::{Document, Graph};
use crate::identity;
use crate::validate::state::filling_decisions;

/// Where a resolved participation's identities are read from.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Source {
    /// The explicit identities declared on this node for the kind.
    Explicit(NodeKey),
    /// The role's members.
    Role(RoleKey),
}

/// One node's participation of one kind, resolved.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Resolved {
    origin: ParticipationOrigin,
    source: Source,
}

/// Pass 3's output.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Participation {
    /// Each role's own members (from its filling decision or direct fill), resolved through
    /// aliases, before included roles are unioned in.
    own_roles: BTreeMap<RoleKey, BTreeSet<IdentityKey>>,
    /// Each role's effective members (own members unioned with included roles' own members),
    /// resolved through aliases.
    roles: BTreeMap<RoleKey, BTreeSet<IdentityKey>>,
    /// Each explicit declaration's identities, resolved through aliases.
    explicit: BTreeMap<(NodeKey, KindKey), BTreeSet<IdentityKey>>,
    /// Each node's resolution per kind; a kind that resolves to nothing is absent.
    nodes: BTreeMap<NodeKey, BTreeMap<KindKey, Resolved>>,
    unassigned: BTreeSet<NodeKey>,
    membership_lost: BTreeMap<NodeKey, BTreeSet<KindKey>>,
    /// Merged identities' old keys, each with the identity it resolves to (E6).
    aliases: BTreeMap<IdentityKey, IdentityKey>,
}

impl Participation {
    /// E3: the role's effective members now: its own members unioned with every included role's
    /// members; empty when unfilled.
    #[must_use]
    pub fn members(&self, role: &RoleKey) -> &BTreeSet<IdentityKey> {
        static EMPTY: BTreeSet<IdentityKey> = BTreeSet::new();
        self.roles.get(role).unwrap_or(&EMPTY)
    }

    /// E3: the role's own members now (its filling decision's answer while in effect, else its
    /// direct fill), excluding members brought in via `includes`; empty when unfilled.
    #[must_use]
    pub fn own_members(&self, role: &RoleKey) -> &BTreeSet<IdentityKey> {
        static EMPTY: BTreeSet<IdentityKey> = BTreeSet::new();
        self.own_roles.get(role).unwrap_or(&EMPTY)
    }

    /// E2: where the node's participation of `kind` comes from; none when nothing applies.
    #[must_use]
    pub fn origin(&self, node: &NodeKey, kind: &KindKey) -> Option<&ParticipationOrigin> {
        let resolved = self.nodes.get(node)?.get(kind)?;
        Some(&resolved.origin)
    }

    /// E2: the node's effective identities for `kind`, empty when none.
    #[must_use]
    pub fn identities(&self, node: &NodeKey, kind: &KindKey) -> &BTreeSet<IdentityKey> {
        static EMPTY: BTreeSet<IdentityKey> = BTreeSet::new();
        let Some(resolved) = self.nodes.get(node).and_then(|kinds| kinds.get(kind)) else {
            return &EMPTY;
        };
        match &resolved.source {
            Source::Explicit(on) => self.explicit.get(&(on.clone(), kind.clone())),
            Source::Role(role) => self.roles.get(role),
        }
        .unwrap_or(&EMPTY)
    }

    /// E1: no one owns the node.
    #[must_use]
    pub fn is_unassigned(&self, node: &NodeKey) -> bool {
        self.unassigned.contains(node)
    }

    /// E6: the identity a key names once aliases are followed, so a key from before a merge
    /// reads through to the survivor; an unknown key stands for itself.
    #[must_use]
    pub fn canonical_identity<'a>(&'a self, key: &'a IdentityKey) -> &'a IdentityKey {
        self.aliases.get(key).unwrap_or(key)
    }

    /// B10: the kinds whose seeding identity has left the role the node would inherit.
    #[must_use]
    pub fn membership_lost(&self, node: &NodeKey) -> &BTreeSet<KindKey> {
        static EMPTY: BTreeSet<KindKey> = BTreeSet::new();
        self.membership_lost.get(node).unwrap_or(&EMPTY)
    }
}

/// The identity a key names once aliases are followed (E6); an unknown key stands for itself.
fn canonical(deployment: &Deployment, key: &IdentityKey) -> IdentityKey {
    identity::resolve(deployment, key).unwrap_or(key).clone()
}

/// E3: each role's own members (pass 1) and effective members including any roles it includes
/// one level deep (pass 2).
fn role_members(
    document: &Document,
    relevances: &Relevances,
    deployment: &Deployment,
) -> (
    BTreeMap<RoleKey, BTreeSet<IdentityKey>>,
    BTreeMap<RoleKey, BTreeSet<IdentityKey>>,
) {
    let fillers = filling_decisions(document);
    let mut own_roles: BTreeMap<RoleKey, BTreeSet<IdentityKey>> = BTreeMap::new();
    for role in document.roles.as_map().keys() {
        let members: Vec<&IdentityKey> = match fillers.get(role) {
            Some(decision) => match relevances.answer_in_effect(document, decision) {
                Some(AnswerValue::Identity(identity)) => vec![identity],
                Some(AnswerValue::IdentityList(identities)) => identities.iter().collect(),
                Some(_) | None => Vec::new(),
            },
            None => document
                .state
                .role_fills
                .get(role)
                .map_or_default(|identities| identities.iter().collect()),
        };
        let resolved = members.into_iter().map(|key| canonical(deployment, key));
        own_roles.insert(role.clone(), resolved.collect());
    }
    let mut roles = BTreeMap::new();
    for (key, role) in document.roles.as_map() {
        let mut effective = own_roles.get(key).cloned().unwrap_or_default();
        for included in role.includes.iter() {
            if let Some(members) = own_roles.get(included) {
                effective.extend(members.iter().cloned());
            }
        }
        roles.insert(key.clone(), effective);
    }
    (own_roles, roles)
}

/// Pass 3: every node's effective participations, `unassigned`, and membership loss, in
/// one walk down the tree with an explicit stack (PRACTICES, No recursion).
#[must_use]
pub(crate) fn pass(
    graph: &Graph,
    relevances: &Relevances,
    deployment: &Deployment,
) -> Participation {
    let document = graph.document();
    let (own_roles, roles) = role_members(document, relevances, deployment);
    let mut participation = Participation {
        own_roles,
        roles,
        aliases: deployment
            .aliases
            .keys()
            .map(|old| (old.clone(), canonical(deployment, old)))
            .collect(),
        ..Participation::default()
    };
    let kinds: Vec<KindKey> = std::iter::once(KindKey::owner())
        .chain(document.participation_kinds.as_map().keys().cloned())
        .collect();
    let tree = graph.tree();
    let mut stack: Vec<&NodeKey> = tree.roots().iter().collect();
    while let Some(key) = stack.pop() {
        stack.extend(tree.children(key));
        for kind in &kinds {
            participation.resolve(document, deployment, tree.parent(key), key, kind);
        }
        if participation.identities(key, &KindKey::owner()).is_empty() {
            participation.unassigned.insert(key.clone());
        }
    }
    assert!(participation.nodes.len() <= document.nodes.len());
    assert!(
        participation
            .membership_lost
            .keys()
            .all(|key| participation.nodes.contains_key(key)),
        "only a resolved node loses a member"
    );
    participation
}

impl Participation {
    /// E2 for one node and kind, its parent already resolved; B10's flag beside it.
    fn resolve(
        &mut self,
        document: &Document,
        deployment: &Deployment,
        parent: Option<&NodeKey>,
        key: &NodeKey,
        kind: &KindKey,
    ) {
        let above = parent.and_then(|parent| self.nodes.get(parent)?.get(kind));
        let from_above = inherited_value(document, parent, kind, above);
        let own = self.declared(document, deployment, key, kind);
        if let (Some(Source::Explicit(_)), Some(Source::Role(role))) = (
            own.as_ref().map(|own| &own.source),
            from_above.as_ref().map(|above| &above.source),
        ) {
            let identities = self.explicit.get(&(key.clone(), kind.clone()));
            let seeded = identities.filter(|identities| identities.len() == 1);
            let members = self.members(role);
            if seeded.is_some_and(|identities| !identities.is_subset(members)) {
                let lost = self.membership_lost.entry(key.clone()).or_default();
                lost.insert(kind.clone());
            }
        }
        if let Some(value) = own.or(from_above) {
            let resolved = self.nodes.entry(key.clone()).or_default();
            resolved.insert(kind.clone(), value);
        }
    }
}

/// What a node inherits for `kind`: the nearest declaring ancestor's value, else the default
/// owner (owner only).
fn inherited_value(
    document: &Document,
    parent: Option<&NodeKey>,
    kind: &KindKey,
    above: Option<&Resolved>,
) -> Option<Resolved> {
    if let (Some(above), Some(parent)) = (above, parent) {
        let origin = match &above.origin {
            ParticipationOrigin::Ancestor(_) | ParticipationOrigin::DefaultOwner(_) => {
                above.origin.clone()
            }
            ParticipationOrigin::Explicit | ParticipationOrigin::Role(_) => {
                ParticipationOrigin::Ancestor(parent.clone())
            }
        };
        return Some(Resolved {
            origin,
            source: above.source.clone(),
        });
    }
    let role = document
        .default_owner
        .as_ref()
        .filter(|_| *kind == KindKey::owner())?;
    Some(Resolved {
        origin: ParticipationOrigin::DefaultOwner(role.clone()),
        source: Source::Role(role.clone()),
    })
}

impl Participation {
    /// The node's own declaration for `kind`, recording explicit identities.
    fn declared(
        &mut self,
        document: &Document,
        deployment: &Deployment,
        key: &NodeKey,
        kind: &KindKey,
    ) -> Option<Resolved> {
        let node = document.nodes.get(key)?;
        match node.participations.as_map().get(kind)? {
            ParticipationSource::Identities(identities) => {
                let resolved = identities
                    .iter()
                    .map(|identity| canonical(deployment, identity));
                self.explicit
                    .insert((key.clone(), kind.clone()), resolved.collect());
                Some(Resolved {
                    origin: ParticipationOrigin::Explicit,
                    source: Source::Explicit(key.clone()),
                })
            }
            ParticipationSource::Role(role) => Some(Resolved {
                origin: ParticipationOrigin::Role(role.clone()),
                source: Source::Role(role.clone()),
            }),
        }
    }
}
