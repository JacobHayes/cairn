//! The route file format (A13, A14): import against a base version by path, deterministic
//! export, and the round trips.
#![cfg(test)]

use crate::engine::support;

use cairn_engine::format::{RouteHeading, export, import, plan};
use cairn_engine::{Graph, Records, from_file};
use cairn_schema::{
    Mutation, Mutations, Patch, PatchTarget, RouteFile, SequentialKeys, from_yaml, to_yaml,
};
use patina_dst_proptest::prelude::*;

fn heading() -> RouteHeading {
    RouteHeading {
        route: "exported".parse().unwrap(),
        name: "Exported".parse().unwrap(),
        description: None,
        extends: None,
    }
}

/// Export, write, read, import: the graph that comes back, and the bytes it exports to.
fn round_trip(graph: &Graph) -> (Graph, String, String) {
    let first = to_yaml(&export(graph, &heading())).unwrap();
    let file: RouteFile = from_yaml(&first).unwrap();
    let back = from_file(&file, &mut SequentialKeys::default())
        .unwrap_or_else(|violations| panic!("{violations:#?}\n{first}"));
    let second = to_yaml(&export(&back, &heading())).unwrap();
    (back, first, second)
}

/// A13: every fixture route exports, reads back to the same graph, and exports to the same
/// bytes.
#[test]
fn fixture_routes_round_trip_byte_for_byte() {
    for name in support::fixture_names() {
        if support::route_file(&name).is_none() {
            continue;
        }
        let graph = support::route_graph(&name);
        let (back, first, second) = round_trip(&graph);
        assert_eq!(back.document(), graph.document(), "{name}");
        assert_eq!(first, second, "{name}");
    }
}

/// A13: a node that carries the pointer of an insertion made earlier writes it in the file
/// and reads it back.
#[test]
fn an_inserted_roots_pointer_round_trips() {
    let yaml = "format: 1\nroute: copy\nname: Copy\nnodes:\n\
- {key: n_one, id: one, kind: action, title: One, from_route: {route: security-review, version: 1}}\n\
- {key: n_two, id: two, kind: action, title: Two}\n";
    let file: RouteFile = from_yaml(yaml).unwrap();
    let graph = from_file(&file, &mut SequentialKeys::default())
        .unwrap_or_else(|violations| panic!("{violations:#?}"));
    let (back, ..) = round_trip(&graph);
    assert_eq!(back.document(), graph.document());
    let pointed: Vec<_> = back
        .document()
        .nodes
        .values()
        .filter(|node| node.from_route.is_some())
        .map(|node| node.id.as_str())
        .collect();
    assert_eq!(pointed, ["one"]);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(32))]

    /// A13: export then import is the identity, and two exports are byte-identical.
    #[test]
    fn export_then_import_is_identity(route in cairn_engine::testing::generated::arb_route(1..=60)) {
        let (back, first, second) = round_trip(&route);
        prop_assert_eq!(back.document(), route.document());
        prop_assert_eq!(first, second);
    }

    /// A11, A13: the plan from one generated route to another, applied to a route holding the
    /// first as its latest version, is accepted and leaves the second's structure; the plan
    /// from a graph to itself is empty.
    #[test]
    fn a_plan_turns_one_version_into_another(
        from in cairn_engine::testing::generated::arb_route(1..=40),
        to in cairn_engine::testing::generated::arb_route(1..=40),
    ) {
        // A route holds no identity of this deployment: its generated people are left out.
        let unnamed = |graph: &Graph| {
            let mut document = graph.document().clone();
            let nodes: Vec<_> = document.nodes.values().cloned().collect();
            for mut node in nodes {
                drop(std::mem::take(&mut node.participations));
                document.nodes.put(node).unwrap();
            }
            document
        };
        let (from, to) = (unnamed(&from), unnamed(&to));
        prop_assert!(plan(Some(&from), &from).is_empty());
        let created = std::iter::once(Mutation::CreateRoute {
            name: "Generated".parse().unwrap(),
            description: None,
        })
        .chain(plan(None, &from))
        .collect::<Vec<_>>();
        let route: cairn_schema::RouteId = "generated".parse().unwrap();
        let patch = |id: &str, base, mutations: Vec<Mutation>| Patch {
            id: id.parse().unwrap(),
            target: PatchTarget::Route(route.clone()),
            base_revision: base,
            deployment_revision: None,
            mutations: Mutations::new(mutations).unwrap(),
        };
        let first = patch("p_first", cairn_schema::Revision::NONE, created);
        let records = support::apply(&Records::default(), &first, &support::fixed_inputs())
            .unwrap_or_else(|rejection| panic!("{rejection:#?}"))
            .records()
            .clone();
        let changes = plan(records.latest_graph(&route), &to);
        if changes.is_empty() {
            prop_assert_eq!(records.latest_graph(&route).map(|graph| (&graph.nodes, &graph.roles)), Some((&to.nodes, &to.roles)));
        } else {
            let base = records.revision(&cairn_schema::Domain::Route(route.clone()));
            let second = patch("p_second", base, changes);
            let applied = support::apply(&records, &second, &support::fixed_inputs())
                .unwrap_or_else(|rejection| panic!("{rejection:#?}"));
            let after = applied.records().latest_graph(&route).unwrap();
            prop_assert_eq!(&after.nodes, &to.nodes);
            prop_assert_eq!(&after.roles, &to.roles);
            prop_assert_eq!(&after.participation_kinds, &to.participation_kinds);
            prop_assert_eq!(&after.default_owner, &to.default_owner);
        }
    }
}

/// The vendor route exported with every key left out, then edited: one title changed, the
/// findings moved under testing with their key kept, and a new node added.
fn edited_vendor_file() -> RouteFile {
    let graph = support::route_graph("vendor-evaluation");
    let mut file = export(&graph, &heading());
    for node in file.nodes.as_mut_slice() {
        let moved = node.id.as_str() == "workload";
        if !moved {
            node.key = None;
        }
        for resource in &mut node.resources {
            resource.key = None;
        }
        if node.id.as_str() == "access" {
            node.title = "Environment and data access".parse().unwrap();
        }
        if moved {
            node.parent = Some("testing".parse().unwrap());
        }
    }
    for role in file.roles.as_mut_slice() {
        role.key = None;
    }
    let mut yaml = to_yaml(&file).unwrap();
    yaml.push_str("- id: signoff\n  kind: milestone\n  title: Sign-off\n");
    from_yaml(&yaml).unwrap()
}

/// A13: import of an edited export against its base matches every unchanged node by path and
/// keeps its key, a moved node keeps the key it carries, and an unknown path mints a key the
/// base never held.
#[test]
fn import_matches_unchanged_paths_and_mints_new_ones() {
    let base = support::route_graph("vendor-evaluation");
    let file = edited_vendor_file();
    let imported = import(&file, Some(base.document()), &mut SequentialKeys::default()).unwrap();
    let key_at = |graph: &Graph, path: &str| graph.tree().key_at(&path.parse().unwrap()).cloned();
    for path in [
        "setup/access",
        "setup/plan/draft",
        "reporting/final-review/final-report",
    ] {
        assert_eq!(key_at(&imported, path), key_at(&base, path), "{path}");
    }
    assert_eq!(
        key_at(&imported, "testing/workload"),
        key_at(&base, "setup/workload")
    );
    let minted = key_at(&imported, "signoff").unwrap();
    assert!(base.node(&minted).is_none());
    let base_resources: Vec<_> = base
        .document()
        .nodes
        .values()
        .flat_map(|node| &node.resources)
        .collect();
    let imported_resources: Vec<_> = imported
        .document()
        .nodes
        .values()
        .flat_map(|node| &node.resources)
        .collect();
    assert_eq!(
        imported_resources, base_resources,
        "resources match by title"
    );
    assert_eq!(
        imported.document().roles,
        base.document().roles,
        "roles match by id"
    );
}

/// A minted key is never one the base holds or retired, even when the allocator offers it
/// (the sequential allocator offers `n_1` and `n_2` first).
#[test]
fn a_minted_key_avoids_the_base() {
    let base = from_file(
        &from_yaml("format: 1\nroute: r\nname: R\nnodes:\n- {key: n_1, id: one, kind: action, title: One}\n").unwrap(),
        &mut SequentialKeys::default(),
    )
    .unwrap();
    let mut document = base.document().clone();
    document.retired_keys.nodes.insert("n_2".parse().unwrap());
    let file: RouteFile = from_yaml(
        "format: 1\nroute: r\nname: R\nnodes:\n- {id: other, kind: action, title: Other}\n",
    )
    .unwrap();
    let imported = import(&file, Some(&document), &mut SequentialKeys::default()).unwrap();
    let keys: Vec<&str> = imported
        .document()
        .nodes
        .as_map()
        .keys()
        .map(cairn_schema::NodeKey::as_str)
        .collect();
    assert_eq!(keys, ["n_3"]);
}

/// A13: the plan from no version, of a created route, builds its first version.
#[test]
fn a_plan_from_no_version_builds_the_first_version_of_a_created_route() {
    let graph = support::route_graph("vendor-evaluation");
    let mut mutations: Vec<Mutation> =
        vec![from_yaml("op: create_route\nname: Vendor evaluation\n").unwrap()];
    mutations.extend(plan(None, graph.document()));
    let patch = Patch {
        id: "p_import".parse().unwrap(),
        target: PatchTarget::Route("vendor-evaluation".parse().unwrap()),
        base_revision: cairn_schema::Revision::NONE,
        deployment_revision: None,
        mutations: Mutations::new(mutations).unwrap(),
    };
    let applied = support::apply(&Records::default(), &patch, &support::fixed_inputs()).unwrap();
    assert_eq!(
        &support::latest_graph(applied.records(), "vendor-evaluation"),
        graph.document()
    );
}

/// A route patch of these mutations at the route's revision.
fn route_patch(
    records: &Records,
    mutations: Vec<Mutation>,
) -> Result<Records, cairn_schema::Rejection> {
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let patch = Patch {
        id: "p_import".parse().unwrap(),
        base_revision: records.revision(&cairn_schema::Domain::Route(route.clone())),
        target: PatchTarget::Route(route),
        deployment_revision: None,
        mutations: Mutations::new(mutations).unwrap(),
    };
    support::apply(records, &patch, &support::fixed_inputs())
        .map(|applied| applied.records().clone())
}

/// Invariants (no key is ever reused), A13: a file supplying a key its base retired is
/// rejected; publishing a version that leaves a node out retires it, and a later import
/// that brings that key back is rejected.
#[test]
fn retired_keys_never_come_back_through_an_import() {
    let mut base = support::route_graph("vendor-evaluation").into_document();
    base.retired_keys.nodes.insert(support::key("n_gone"));
    let file: RouteFile = from_yaml(
        "format: 1\nroute: vendor-evaluation\nname: V\nnodes:\n- {key: n_gone, id: back, kind: action, title: Back}\n",
    )
    .unwrap();
    let refused = import(&file, Some(&base), &mut SequentialKeys::default()).unwrap_err();
    let codes: Vec<_> = refused.as_slice().iter().map(|found| found.code).collect();
    assert_eq!(codes, [cairn_schema::ViolationCode::RetiredKeyReused]);

    let full = support::route_graph("vendor-evaluation").into_document();
    let mut without = full.clone();
    without.nodes.remove(&support::key("n_workload"));
    let seeded = support::seeded("vendor-evaluation");
    let published = route_patch(&seeded, plan(Some(&full), &without)).unwrap();
    let second = published.versions.values().next_back().unwrap();
    assert!(
        second
            .graph
            .retired_keys
            .nodes
            .contains(&support::key("n_workload"))
    );
    let again = plan(Some(&second.graph), &full);
    let codes = support::codes(route_patch(&published, again).map(|_| unreachable!()));
    assert_eq!(codes, [cairn_schema::ViolationCode::RetiredKeyReused]);
}

/// A13, A11: a route holding the most roles, imported with one of them replaced by another,
/// plans the removal before the addition, so the change stays within the role count at every
/// step and publishes.
#[test]
fn a_plan_replacing_a_role_in_a_full_route_removes_it_first() {
    let roles = |names: std::ops::Range<u32>| -> String {
        names
            .map(|at| format!("{{key: r_{at}, id: role{at}}}"))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let file = |names: std::ops::Range<u32>| -> Graph {
        let yaml = format!(
            "format: 1\nroute: full\nname: Full\nroles: [{}]\nnodes:\n- {{key: n_one, id: one, kind: action, title: One}}\n",
            roles(names)
        )
        .replace("\\\n", "\n");
        from_file(
            &from_yaml::<RouteFile>(&yaml).unwrap(),
            &mut SequentialKeys::default(),
        )
        .unwrap_or_else(|violations| panic!("{violations:#?}\n{yaml}"))
    };
    let full = file(0..32);
    let replaced = file(1..33);
    let created = vec![Mutation::CreateRoute {
        name: "Full".parse().unwrap(),
        description: None,
    }]
    .into_iter()
    .chain(plan(None, full.document()))
    .collect::<Vec<_>>();
    let first = Patch {
        id: "p_full".parse().unwrap(),
        target: PatchTarget::Route("full".parse().unwrap()),
        base_revision: cairn_schema::Revision::NONE,
        deployment_revision: None,
        mutations: Mutations::new(created).unwrap(),
    };
    let records = support::apply(&Records::default(), &first, &support::fixed_inputs())
        .unwrap_or_else(|rejection| panic!("{rejection:#?}"))
        .records()
        .clone();
    let route = "full".parse().unwrap();
    let changes = plan(records.latest_graph(&route), replaced.document());
    let second = Patch {
        id: "p_swap".parse().unwrap(),
        target: PatchTarget::Route(route.clone()),
        base_revision: records.revision(&cairn_schema::Domain::Route(route)),
        deployment_revision: None,
        mutations: Mutations::new(changes).unwrap(),
    };
    let swapped = support::apply(&records, &second, &support::fixed_inputs())
        .unwrap_or_else(|rejection| panic!("{rejection:#?}"));
    assert_eq!(
        swapped
            .records()
            .latest_graph(&"full".parse().unwrap())
            .unwrap()
            .roles
            .len(),
        32
    );
}
