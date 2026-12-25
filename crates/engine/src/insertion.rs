//! What segment insertion shares with whatever later moves an insertion's keys (B13): the
//! pure function that mints every key an insertion creates from the insertion's key and the
//! key in the segment, and the translation of a node's references from the segment's keys to
//! the graph's. Both are pure, so a proposal's preview and its apply write the same keys.
//!
//! Cost: one pass over a node's fields, each reference one lookup.

use cairn_schema::id::fnv1a_body;
use cairn_schema::{
    AttachmentKey, Graph, InsertionKey, KeyRefs, KindKey, MapReferences, Node, NodeField, NodeKey,
    ParticipationKind, Prefixed, Role, RoleKey,
};

/// B13: the key of type `K` an insertion mints for the object that has `segment_key` in the
/// segment: the prefix and 16 hex digits of the FNV-1a hash of the insertion key, a tag for
/// the object's kind, and the segment key. Two insertions of one version into one graph have
/// different keys, so all their minted keys differ.
///
/// # Panics
///
/// Never: the body is 16 hex digits, a slug within the key length.
#[must_use]
pub(crate) fn mint<K: Prefixed>(insertion: &InsertionKey, segment_key: &str) -> K {
    let tag = K::PREFIX.trim_end_matches('_');
    let body = fnv1a_body(&[
        insertion.as_str().as_bytes(),
        &[0],
        tag.as_bytes(),
        &[0],
        segment_key.as_bytes(),
    ]);
    match K::from_body(&body) {
        Ok(key) => key,
        Err(error) => unreachable!("a minted body is a slug: {error}"),
    }
}

/// B13, A6: the graph's role an untouched route role maps onto: the one with the same id and
/// cardinality, unless mapping onto it would produce a nested role include (an incoming included
/// role landing on a host role that already includes others, or an incoming including role
/// landing on a host role that is already included).
pub(crate) fn default_role<'a>(
    host: &'a Graph,
    route: &Graph,
    role: &Role<KeyRefs>,
) -> Option<&'a Role<KeyRefs>> {
    let held = host
        .roles
        .values()
        .find(|held| held.id == role.id && held.multi == role.multi)?;
    let route_included = route
        .roles
        .values()
        .any(|other| other.includes.as_set().contains(&role.key));
    let host_included = host
        .roles
        .values()
        .any(|other| other.includes.as_set().contains(&held.key));
    let nests = (route_included && !held.includes.is_empty())
        || (!role.includes.is_empty() && host_included);
    (!nests).then_some(held)
}

/// B13: the graph's participation kind an untouched route kind maps onto, as for roles.
pub(crate) fn default_kind<'a>(
    host: &'a Graph,
    kind: &ParticipationKind<KeyRefs>,
) -> Option<&'a ParticipationKind<KeyRefs>> {
    host.participation_kinds
        .values()
        .find(|held| held.id == kind.id && held.multi == kind.multi)
}

/// The graph's key for each key a segment node refers to.
pub(crate) struct Remap<'a> {
    /// A node key in the segment, to its key in the graph.
    pub node: &'a dyn Fn(&NodeKey) -> NodeKey,
    /// A role key in the segment, to its key in the graph.
    pub role: &'a dyn Fn(&RoleKey) -> RoleKey,
    /// A participation kind key in the segment, to its key in the graph (`owner` to itself).
    pub kind: &'a dyn Fn(&KindKey) -> KindKey,
    /// A resource key in the segment, to its key in the graph.
    pub resource: &'a dyn Fn(&AttachmentKey) -> AttachmentKey,
    /// The first message draft of the node being copied that passes the body limit with its
    /// placeholders translated to longer keys: the segment's resource, and the draft's size.
    pub draft_too_long: Option<(AttachmentKey, usize)>,
    /// Whether the node being copied has participations of two kinds that map to one kind of
    /// the graph.
    pub kinds_collapsed: bool,
}

/// Why a node does not copy.
pub(crate) enum Refusal {
    /// A message draft passes the body limit once its keys are minted: the message.
    DraftTooLong(String),
    /// Participations of two kinds map to one kind of the graph.
    KindsCollapsed,
}

impl Remap<'_> {
    /// The node as the graph holds it: its own key, parent, edges, and every reference
    /// translated.
    ///
    /// # Errors
    ///
    /// When a message draft, with its placeholders translated to longer keys, passes the body
    /// limit, or participations of two kinds map to one kind.
    pub(crate) fn copy(&mut self, node: &Node<KeyRefs>) -> Result<Node<KeyRefs>, Refusal> {
        self.draft_too_long = None;
        self.kinds_collapsed = false;
        let copy = node.map_references(self);
        if let Some((resource, bytes)) = self.draft_too_long.take() {
            return Err(Refusal::DraftTooLong(format!(
                "message draft {resource} is {bytes} bytes once its keys are minted"
            )));
        }
        if self.kinds_collapsed {
            return Err(Refusal::KindsCollapsed);
        }
        Ok(copy)
    }
}

impl MapReferences<KeyRefs, KeyRefs> for Remap<'_> {
    fn node(&mut self, node: &NodeKey, _: Option<NodeField>) -> Option<NodeKey> {
        Some((self.node)(node))
    }

    fn role(&mut self, role: &RoleKey, _: Option<NodeField>) -> Option<RoleKey> {
        Some((self.role)(role))
    }

    fn kind(&mut self, kind: &KindKey) -> Option<KindKey> {
        Some((self.kind)(kind))
    }

    fn own_key(&mut self, key: &NodeKey) -> NodeKey {
        (self.node)(key)
    }

    fn resource_key(&mut self, key: &AttachmentKey) -> AttachmentKey {
        (self.resource)(key)
    }

    fn draft_too_long(&mut self, resource: &AttachmentKey, bytes: usize) {
        self.draft_too_long.get_or_insert((resource.clone(), bytes));
    }

    fn kinds_collapsed(&mut self, _: &KindKey) {
        self.kinds_collapsed = true;
    }
}

#[cfg(test)]
mod tests {
    use cairn_schema::{KindKey, NodeKey, SequentialKeys, from_yaml};

    use super::{Refusal, Remap, mint};

    /// A node that has the panel in two participation kinds.
    fn node() -> cairn_schema::Node<cairn_schema::KeyRefs> {
        let yaml = "format: 1\nroute: test\nname: Test\n\
            roles:\n- id: panel\n  title: Panel\n  multi: true\n\
            participation_kinds:\n- id: reviewer\n  title: Reviewer\n  multi: true\n\
            - id: observer\n  title: Observer\n  multi: true\n\
            nodes:\n- id: review\n  kind: action\n  title: Review\n  participations:\n    \
            reviewer: panel\n    observer: panel\n";
        let file = from_yaml(yaml).unwrap_or_else(|error| panic!("{error}\n{yaml}"));
        let graph = crate::from_file(&file, &mut SequentialKeys::default()).unwrap();
        graph.document().nodes.values().next().unwrap().clone()
    }

    /// B13: kinds that stay apart copy; two that map to one are refused, not merged.
    #[test]
    fn participations_of_two_kinds_that_map_to_one_are_refused() {
        let node = node();
        assert_eq!(node.participations.as_map().len(), 2);
        let keep = |key: &KindKey| key.clone();
        let merge = |_: &KindKey| mint::<KindKey>(&"i_one".parse().unwrap(), "merged");
        for (kind, refused) in [
            (&keep as &dyn Fn(&KindKey) -> KindKey, false),
            (&merge, true),
        ] {
            let same = |key: &NodeKey| key.clone();
            let role = |key: &cairn_schema::RoleKey| key.clone();
            let resource = |key: &cairn_schema::AttachmentKey| key.clone();
            let mut remap = Remap {
                node: &same,
                role: &role,
                kind,
                resource: &resource,
                draft_too_long: None,
                kinds_collapsed: false,
            };
            match remap.copy(&node) {
                Ok(copy) => {
                    assert!(!refused);
                    assert_eq!(copy.participations.as_map().len(), 2);
                }
                Err(Refusal::KindsCollapsed) => assert!(refused),
                Err(Refusal::DraftTooLong(message)) => panic!("{message}"),
            }
        }
    }
}
