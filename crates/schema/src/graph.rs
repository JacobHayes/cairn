//! The graph (PRD glossary, Graph; ARCHITECTURE, Engine > Model) in its two forms: the
//! [`RouteFile`], the file document as written (paths and ids, keys optional), and the
//! [`Graph`], the graph document resolved (keys everywhere), which also carries journey
//! state. Route versions are graphs with empty state.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

use crate::collections::{BoundedSet, BoundedVec, HasKey, Keyed, KindCount, NodeCount, RoleCount};
use crate::id::{KindKey, NodeKey, RoleKey, RouteId, Slug};
use crate::node::Node;
use crate::number::VersionNumber;
use crate::refs::{FileRefs, KeyRefs, References, key_absent};
use crate::state::JourneyState;
use crate::text::{Markdown, Title};

// PRD: A6.
/// A role: a named slot, single or multi valued, filled per journey with identities.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(deny_unknown_fields, bound = "")]
#[schemars(bound = "R: References", rename = "Role{R}")]
pub struct Role<R: References> {
    /// The stable key: optional in a file.
    #[serde(skip_serializing_if = "key_absent")]
    pub key: R::RoleKey,
    /// The id, unique in the graph.
    pub id: Slug,
    /// A label.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<Title>,
    /// Filled by several identities rather than one.
    #[serde(default, skip_serializing_if = "crate::serde_util::is_false")]
    pub multi: bool,
    /// Other roles whose members this role also holds, read live. Only a multi role includes; a
    /// role it includes includes none.
    #[serde(default, skip_serializing_if = "BoundedSet::is_empty")]
    pub includes: BoundedSet<R::Role, RoleCount>,
}

/// Whether the built-in `owner` kind is held by several identities (A7): it is single-valued.
pub const OWNER_KIND_MULTI: bool = false;

/// A6, A7: whether a role of cardinality `role_multi` can fill a slot (a participation kind,
/// or the default owner) of cardinality `slot_multi`: a single-valued slot cannot take a
/// multi-valued role, and a multi-valued slot takes either.
#[must_use]
pub const fn role_fits_slot(slot_multi: bool, role_multi: bool) -> bool {
    slot_multi || !role_multi
}

// PRD: A7.
/// A participation kind a graph declares beyond the built-in `owner`.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(deny_unknown_fields, bound = "")]
#[schemars(bound = "R: References", rename = "ParticipationKind{R}")]
pub struct ParticipationKind<R: References> {
    /// The stable key: optional in a file.
    #[serde(skip_serializing_if = "key_absent")]
    pub key: R::KindKey,
    /// The id, unique in the graph.
    pub id: Slug,
    /// A label.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<Title>,
    /// Held by several identities rather than one.
    #[serde(default, skip_serializing_if = "crate::serde_util::is_false")]
    pub multi: bool,
}

impl HasKey for Role<KeyRefs> {
    type Key = RoleKey;

    fn key(&self) -> &RoleKey {
        &self.key
    }
}

impl HasKey for ParticipationKind<KeyRefs> {
    type Key = KindKey;

    fn key(&self) -> &KindKey {
        &self.key
    }
}

/// The version of the file format a route file is written in. Only version 1 exists.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "u32", into = "u32")]
pub struct FormatVersion;

impl JsonSchema for FormatVersion {
    fn schema_name() -> std::borrow::Cow<'static, str> {
        "FormatVersion".into()
    }

    fn json_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
        schemars::json_schema!({ "const": 1, "description": "The file format version." })
    }
}

impl TryFrom<u32> for FormatVersion {
    type Error = String;

    fn try_from(version: u32) -> Result<Self, String> {
        if version == 1 {
            Ok(FormatVersion)
        } else {
            Err(format!(
                "file format {version} is not supported; this build reads format 1"
            ))
        }
    }
}

impl From<FormatVersion> for u32 {
    fn from(_: FormatVersion) -> u32 {
        1
    }
}

// PRD: A13, A14.
// ARCHITECTURE: File format.
/// The file document: a route version as
/// written, unresolved. Nodes refer to each other by path and to roles and kinds by id;
/// keys may be left out for import to match by path against the version extended, or mint.
/// The JSON Schema in `schema/` describes this type.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RouteFile {
    /// The file format version.
    pub format: FormatVersion,
    /// The route's id.
    pub route: RouteId,
    /// The route's name.
    pub name: Title,
    /// What the route is for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<Markdown>,
    /// The published version this one extends, or none for a new route.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub extends: Option<VersionNumber>,
    // PRD: A6.
    /// The role that owns nodes no ancestor gives an owner.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_owner: Option<Slug>,
    /// The roles.
    #[serde(default, skip_serializing_if = "BoundedVec::is_empty")]
    pub roles: BoundedVec<Role<FileRefs>, RoleCount>,
    /// The participation kinds beyond `owner`.
    #[serde(default, skip_serializing_if = "BoundedVec::is_empty")]
    pub participation_kinds: BoundedVec<ParticipationKind<FileRefs>, KindCount>,
    /// The nodes, each naming its parent by path.
    pub nodes: BoundedVec<Node<FileRefs>, NodeCount>,
}

// PRD: Invariants: a removed key never comes back as a new object.
/// Every key a graph has retired.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RetiredKeys {
    /// Retired node keys.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub nodes: BTreeSet<NodeKey>,
    /// Retired role keys.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub roles: BTreeSet<RoleKey>,
    /// Retired participation kind keys.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub kinds: BTreeSet<KindKey>,
}

impl RetiredKeys {
    /// True when no key has been retired.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty() && self.roles.is_empty() && self.kinds.is_empty()
    }
}

// ARCHITECTURE: Engine > Model.
/// The graph document (resolved): nodes, roles, and kinds by key, every reference a key,
/// and, for a journey, its state. Collections serialize
/// sorted by key, so a graph has one serialization.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Graph {
    // PRD: A6.
    /// The role that owns nodes no ancestor gives an owner.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_owner: Option<RoleKey>,
    /// The roles.
    #[serde(default, skip_serializing_if = "Keyed::is_empty")]
    pub roles: Keyed<Role<KeyRefs>, RoleCount>,
    /// The participation kinds beyond `owner`.
    #[serde(default, skip_serializing_if = "Keyed::is_empty")]
    pub participation_kinds: Keyed<ParticipationKind<KeyRefs>, KindCount>,
    /// The nodes.
    #[serde(default, skip_serializing_if = "Keyed::is_empty")]
    pub nodes: Keyed<Node<KeyRefs>, NodeCount>,
    /// Every key the graph has retired.
    #[serde(default, skip_serializing_if = "RetiredKeys::is_empty")]
    pub retired_keys: RetiredKeys,
    /// Journey state; empty for a route version.
    #[serde(default, skip_serializing_if = "JourneyState::is_empty")]
    pub state: JourneyState,
}

// PRD: A3.
/// An explicit `requires` edge, identified by its two ends: `node` requires `requires`.
/// The graph document holds edges on the dependent node's `requires` list; changes and
/// removals name them this way.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(deny_unknown_fields)]
pub struct Edge {
    /// The dependent node.
    pub node: NodeKey,
    /// The node it requires.
    pub requires: NodeKey,
}
