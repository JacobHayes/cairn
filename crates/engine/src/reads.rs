//! What route headers and published versions a patch still needs loaded before [`crate::apply`]
//! can run (A11, A21, B1, B13): shared by the server's store loader and the browser's WASM
//! previews so both follow transitive route includes the same way.
//!
//! Cost: one pass over the patch's effective mutations and the nodes of every route version
//! currently held in `records`.

use std::collections::BTreeSet;

use cairn_schema::{Lineage, Mutation, NodeFieldValue, Patch, PatchTarget, RouteId};
use serde::{Deserialize, Serialize};

use crate::records::Records;

/// Route headers and published versions not yet in `records` that a patch needs loaded.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reads {
    /// Route headers missing from `records.routes`.
    pub routes: BTreeSet<RouteId>,
    /// Published route versions missing from `records.versions`.
    pub versions: BTreeSet<Lineage>,
}

impl Reads {
    /// True when nothing further is needed.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.routes.is_empty() && self.versions.is_empty()
    }
}

/// The route headers and published versions `patch` still needs loaded beyond what `records`
/// already holds. Callers loop: load what `reads` names, insert what exists into `records`, and
/// ask again until `reads` is empty or nothing new loads (bounded by containment depth).
#[must_use]
pub fn reads(records: &Records, patch: &Patch) -> Reads {
    let mut needed = Reads::default();
    let mut mutations: Vec<&Mutation> = Vec::new();
    let mut applies_proposal = false;

    for mutation in patch.mutations.as_slice() {
        match mutation {
            Mutation::ApplyProposal { proposal, .. } => {
                applies_proposal = true;
                if let Some(held) = records.proposals.get(proposal) {
                    mutations.extend(held.draft.mutations.as_slice());
                }
            }
            other => mutations.push(other),
        }
    }

    if let PatchTarget::Route(id) = &patch.target
        && (applies_proposal || mutations.iter().any(|mutation| mutation.edits_graph()))
        && let Some(latest) = records
            .routes
            .get(id)
            .and_then(|route| route.versions.iter().next_back().copied())
    {
        needed.versions.insert(Lineage {
            route: id.clone(),
            version: latest,
        });
    }

    let mut included_routes: BTreeSet<RouteId> = BTreeSet::new();
    collect_mutation_reads(&mutations, &mut needed, &mut included_routes);

    // Inspect every loaded route version for `includes` references so transitive includes are
    // pulled in wave by wave.
    for version in records.versions.values() {
        for node in version.graph.nodes.values() {
            if let Some(route) = node.payload.includes() {
                included_routes.insert(route.clone());
            }
        }
    }

    for route_id in included_routes {
        match records.routes.get(&route_id) {
            None => {
                needed.routes.insert(route_id);
            }
            Some(route) if !route.header.retired => {
                if let Some(latest) = route.versions.iter().next_back().copied() {
                    needed.versions.insert(Lineage {
                        route: route_id,
                        version: latest,
                    });
                }
            }
            Some(_) => {}
        }
    }

    needed.routes.retain(|id| !records.routes.contains_key(id));
    needed
        .versions
        .retain(|lineage| !records.versions.contains_key(lineage));
    needed
}

fn collect_mutation_reads(
    mutations: &[&Mutation],
    needed: &mut Reads,
    included_routes: &mut BTreeSet<RouteId>,
) {
    for mutation in mutations {
        match mutation {
            Mutation::CreateJourney {
                from: Some(from), ..
            }
            | Mutation::InsertRoute { route: from, .. } => {
                needed.routes.insert(from.route.clone());
                needed.versions.insert(from.clone());
            }
            Mutation::AddNode { node } | Mutation::ReplaceNode { node } => {
                if let Some(route) = node.payload.includes() {
                    included_routes.insert(route.clone());
                }
            }
            Mutation::SetNodeField {
                value: NodeFieldValue::Includes(Some(route)),
                ..
            } => {
                included_routes.insert(route.clone());
            }
            _ => {}
        }
    }
}
