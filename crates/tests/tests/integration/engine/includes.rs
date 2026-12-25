//! Tests for live route composition via `includes` on route groups (A21).
#![cfg(test)]
#![allow(clippy::unwrap_used, clippy::too_many_lines)]

use std::collections::BTreeSet;

use cairn_engine::format::RouteHeading;
use cairn_engine::{ApplyInputs, Graph, Records, Tree, derive, export, from_file, preview, replay};
use cairn_schema::{
    Actor, AnswerSpec, DisplayState, Domain, EventType, KeyRefs, Lineage, Node, NodeKey, NodeKind,
    Patch, Payload, Rejection, RouteFile, RouteId, SequentialKeys, Subject, VersionNumber,
    ViolationCode, from_yaml, to_yaml,
};
use serde_json::json;

use super::support::{self, apply};

fn inputs() -> ApplyInputs {
    ApplyInputs {
        today: "2026-10-06".parse().unwrap(),
        at: "2026-10-06T12:00:00Z".parse().unwrap(),
        actor: serde_json::from_value::<Actor>(json!({"user": "u_author"})).unwrap(),
        note: None,
    }
}

fn patch(value: serde_json::Value) -> Patch {
    serde_json::from_value(value).unwrap()
}

fn apply_ok(records: &Records, value: serde_json::Value) -> Records {
    apply(records, &patch(value), &inputs())
        .unwrap_or_else(|rejection| panic!("expected apply to succeed, got {rejection:#?}"))
        .records()
        .clone()
}

fn apply_err(records: &Records, value: serde_json::Value) -> Vec<cairn_schema::Violation> {
    match apply(records, &patch(value), &inputs()) {
        Err(Rejection::Invalid { violations }) => violations.as_slice().to_vec(),
        other => panic!("expected Invalid rejection, got {other:#?}"),
    }
}

fn node_by_path<'a>(graph: &'a cairn_schema::Graph, want: &str) -> &'a Node<KeyRefs> {
    let tree = Tree::build(graph);
    graph
        .nodes
        .values()
        .find(|node| tree.path(&node.key).map(ToString::to_string).as_deref() == Some(want))
        .unwrap_or_else(|| {
            let paths: Vec<_> = graph
                .nodes
                .values()
                .filter_map(|node| tree.path(&node.key).map(ToString::to_string))
                .collect();
            panic!("missing path {want}; available: {paths:?}")
        })
}

/// A21: publishing `security-review` v2 after `product-launch` v1 means a journey started from
/// `product-launch` v1 copies `security-review` v2 (latest published version at creation time).
#[test]
fn journey_expands_latest_published_version_of_included_route() {
    let records = support::seeded("product-launch");
    // Publish v2 of security-review with an extra deliverable.
    let records = apply_ok(
        &records,
        json!({
            "id": "p_sr_v2",
            "target": {"route": "security-review"},
            "base_revision": 1,
            "mutations": [{
                "op": "add_node",
                "node": {
                    "key": "n_pen_test",
                    "id": "pen-test",
                    "parent": "n_review",
                    "kind": "deliverable",
                    "title": "Penetration test"
                }
            }]
        }),
    );
    assert_eq!(
        records
            .routes
            .get(&"security-review".parse::<RouteId>().unwrap())
            .unwrap()
            .versions
            .iter()
            .copied()
            .max(),
        Some(VersionNumber::try_from(2).unwrap())
    );

    let after = apply_ok(
        &records,
        json!({
            "id": "p_start",
            "target": {"journey": "j_latest"},
            "base_revision": 0,
            "mutations": [{
                "op": "create_journey",
                "name": "Launch with v2 security",
                "from": {"route": "product-launch", "version": 1}
            }]
        }),
    );
    let journey = &after.journeys[&"j_latest".parse().unwrap()];
    let copied_root = node_by_path(&journey.graph, "data-protection/security-review");
    assert_eq!(
        copied_root.from_route,
        Some(Lineage {
            route: "security-review".parse().unwrap(),
            version: VersionNumber::try_from(2).unwrap(),
        })
    );
    // The new v2 deliverable is present under data-protection/security-review.
    let pen_test = node_by_path(&journey.graph, "data-protection/security-review/pen-test");
    assert_eq!(pen_test.kind(), NodeKind::Deliverable);
    // The host include group's `includes` field was cleared on the journey.
    let host_group = journey
        .graph
        .nodes
        .get(&"n_data_protection".parse().unwrap())
        .unwrap();
    assert_eq!(host_group.payload.includes(), None);
}

/// A21: two include groups of `security-review` in one route expand with distinct minted keys,
/// share one `reviewer` role, and omit the second filling decision.
#[test]
fn two_includes_of_same_route_mint_distinct_keys_and_share_role() {
    let records = support::seeded("security-review");
    let records = apply_ok(
        &records,
        json!({
            "id": "p_dual",
            "target": {"route": "dual-review"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "Dual review"},
                {"op": "add_node", "node": {
                    "key": "n_first", "id": "first", "kind": "group", "title": "First",
                    "includes": "security-review"
                }},
                {"op": "add_node", "node": {
                    "key": "n_second", "id": "second", "kind": "group", "title": "Second",
                    "includes": "security-review"
                }}
            ]
        }),
    );
    let after = apply_ok(
        &records,
        json!({
            "id": "p_start",
            "target": {"journey": "j_dual"},
            "base_revision": 0,
            "mutations": [{
                "op": "create_journey",
                "name": "Dual",
                "from": {"route": "dual-review", "version": 1}
            }]
        }),
    );
    let graph = &after.journeys[&"j_dual".parse().unwrap()].graph;
    let first_root = node_by_path(graph, "first/security-review");
    let second_root = node_by_path(graph, "second/security-review");
    assert_ne!(first_root.key, second_root.key);
    let first_sens = node_by_path(graph, "first/security-review/sensitivity");
    let second_sens = node_by_path(graph, "second/security-review/sensitivity");
    assert_ne!(first_sens.key, second_sens.key);

    // One shared `reviewer` role, filled by the first include's `who-reviews`; second omitted.
    let reviewer_roles: Vec<_> = graph
        .roles
        .values()
        .filter(|role| role.id.as_str() == "reviewer")
        .collect();
    assert_eq!(reviewer_roles.len(), 1);
    let fillers: Vec<_> = graph
        .nodes
        .values()
        .filter(|node| {
            matches!(
                &node.payload,
                Payload::Decision(d)
                    if matches!(
                        d.answer,
                        AnswerSpec::Identity { fills_role: Some(_) }
                            | AnswerSpec::IdentityList { fills_role: Some(_) }
                    )
            )
        })
        .collect();
    assert_eq!(fillers.len(), 1);
    let tree = Tree::build(graph);
    assert_eq!(
        tree.path(&fillers[0].key)
            .map(ToString::to_string)
            .as_deref(),
        Some("first/security-review/who-reviews")
    );
}

/// A21: when an included route has a role whose filling decision is read by an inner condition,
/// and the host already fills a role with that id, `plan_insertion` mints a separate role and
/// expansion succeeds cleanly.
#[test]
fn include_with_conditioned_filling_decision_mints_separate_role() {
    let records = Records::default();
    let records = apply_ok(
        &records,
        json!({
            "id": "p_inner",
            "target": {"route": "inner-cond"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "Inner conditioned"},
                {"op": "add_role", "role": {"key": "r_lead", "id": "lead", "title": "Lead"}},
                {"op": "add_node", "node": {
                    "key": "n_pick_lead", "id": "pick-lead", "kind": "decision",
                    "title": "Pick lead", "prompt": "Who leads?",
                    "answer_type": "identity", "fills_role": "r_lead"
                }},
                {"op": "add_node", "node": {
                    "key": "n_work", "id": "work", "kind": "action",
                    "title": "Lead work",
                    "relevant_when": {"answered": "n_pick_lead"}
                }}
            ]
        }),
    );
    let records = apply_ok(
        &records,
        json!({
            "id": "p_outer",
            "target": {"route": "outer-host"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "Outer host"},
                {"op": "add_role", "role": {"key": "r_host_lead", "id": "lead", "title": "Lead"}},
                {"op": "add_node", "node": {
                    "key": "n_host_pick", "id": "host-pick", "kind": "decision",
                    "title": "Host pick", "prompt": "Who leads host?",
                    "answer_type": "identity", "fills_role": "r_host_lead"
                }},
                {"op": "add_node", "node": {
                    "key": "n_inc", "id": "inc", "kind": "group", "title": "Included",
                    "includes": "inner-cond"
                }}
            ]
        }),
    );
    let after = apply_ok(
        &records,
        json!({
            "id": "p_start",
            "target": {"journey": "j_cond"},
            "base_revision": 0,
            "mutations": [{
                "op": "create_journey",
                "name": "Cond",
                "from": {"route": "outer-host", "version": 1}
            }]
        }),
    );
    let graph = &after.journeys[&"j_cond".parse().unwrap()].graph;
    // Two distinct roles exist (host's `lead` + minted separate role for inner), both with fillers.
    assert_eq!(graph.roles.len(), 2);
    let _ = node_by_path(graph, "inc/pick-lead");
    let _ = node_by_path(graph, "inc/work");
}

/// A21: in the `product-launch` scenario, answering `handles-personal-data = false` makes all
/// copied `security-review` nodes `not_relevant`, and revising to `true` in step 6 is a single
/// 1-event patch that brings the copied nodes into scope and onto the frontier.
#[test]
fn product_launch_scenario_toggles_included_security_review() {
    let (_, steps) = support::run("product-launch");
    assert_eq!(steps.len(), 6);

    // After step 5 (`handles-personal-data` is false): copied security-review nodes are not_relevant.
    let before = steps[4].records();
    let journey_before = &before.journeys[&"j_launch".parse().unwrap()];
    let graph_before = Graph::new(journey_before.graph.clone(), &before.deployment).unwrap();
    let mut di_before = support::derive_inputs_of(before);
    di_before.today = "2026-11-09".parse().unwrap();
    di_before.now = "2026-11-09T09:00:00Z".parse().unwrap();
    let derive_before = derive(
        &graph_before,
        Some("2026-09-01".parse().unwrap()),
        &di_before,
    );
    let sens_key = node_by_path(
        &journey_before.graph,
        "data-protection/security-review/sensitivity",
    )
    .key
    .clone();
    assert_eq!(
        derive_before.display_state(&graph_before, &sens_key),
        DisplayState::NotRelevant
    );

    // Step 6 revises `handles-personal-data` to true in 1 event.
    assert_eq!(steps[5].events().len(), 1);
    assert_eq!(steps[5].events()[0].event_type, EventType::AnswerSet);

    let after = steps[5].records();
    let journey_after = &after.journeys[&"j_launch".parse().unwrap()];
    let graph_after = Graph::new(journey_after.graph.clone(), &after.deployment).unwrap();
    let mut di_after = support::derive_inputs_of(after);
    di_after.today = "2026-11-10".parse().unwrap();
    di_after.now = "2026-11-10T09:00:00Z".parse().unwrap();
    let derive_after = derive(&graph_after, Some("2026-09-01".parse().unwrap()), &di_after);
    assert_eq!(
        derive_after.display_state(&graph_after, &sens_key),
        DisplayState::Ready
    );
    assert!(derive_after.blocking().frontier().contains(&sens_key));
}

/// A21: self-include and multi-hop cycles (`a -> b -> a`) are rejected with `IncludeCycle` on
/// route publish and listed in route proposal review with the cycle chain message.
#[test]
fn self_and_multi_hop_include_cycles_are_rejected_and_listed_in_review() {
    // Self-include on publish.
    let self_violations = apply_err(
        &Records::default(),
        json!({
            "id": "p_self",
            "target": {"route": "self-inc"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "Self"},
                {"op": "add_node", "node": {
                    "key": "n_loop", "id": "loop", "kind": "group", "title": "Loop",
                    "includes": "self-inc"
                }}
            ]
        }),
    );
    assert!(
        self_violations
            .iter()
            .any(|v| v.code == ViolationCode::IncludeCycle
                && v.message.contains("self-inc includes self-inc")),
        "expected self-include cycle violation, got {self_violations:#?}"
    );

    // Multi-hop cycle: `route-a` v1 (empty), `route-b` v1 includes `route-a`, then `route-a` v2
    // includes `route-b`.
    let records = apply_ok(
        &Records::default(),
        json!({
            "id": "p_a1",
            "target": {"route": "route-a"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "Route A"},
                {"op": "add_node", "node": {
                    "key": "n_a_work", "id": "a-work", "kind": "action", "title": "A work"
                }}
            ]
        }),
    );
    let records = apply_ok(
        &records,
        json!({
            "id": "p_b1",
            "target": {"route": "route-b"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "Route B"},
                {"op": "add_node", "node": {
                    "key": "n_inc_a", "id": "inc-a", "kind": "group", "title": "Inc A",
                    "includes": "route-a"
                }}
            ]
        }),
    );
    let cycle_patch = json!({
        "id": "p_a2",
        "target": {"route": "route-a"},
        "base_revision": 1,
        "mutations": [{
            "op": "add_node",
            "node": {
                "key": "n_inc_b", "id": "inc-b", "kind": "group", "title": "Inc B",
                "includes": "route-b"
            }
        }]
    });
    let cycle_violations = apply_err(&records, cycle_patch.clone());
    assert!(
        cycle_violations
            .iter()
            .any(|v| v.code == ViolationCode::IncludeCycle
                && v.message
                    .contains("route-a includes route-b includes route-a")),
        "expected multi-hop cycle chain, got {cycle_violations:#?}"
    );

    // Proposal review lists the same cycle violation.
    let draft = cairn_schema::ProposalDraft::new(
        "Cycle".parse().unwrap(),
        None,
        cairn_schema::Revision::NONE.next(),
        patch(cycle_patch).mutations.into(),
        cairn_schema::BoundedVec::default(),
    )
    .unwrap();
    let reviewed = preview(
        &records,
        &Domain::Route("route-a".parse().unwrap()),
        &draft,
        &inputs(),
        &support::derive_inputs_of(&records),
    );
    assert!(
        reviewed
            .violations
            .iter()
            .any(|v| v.code == ViolationCode::IncludeCycle
                && v.message
                    .contains("route-a includes route-b includes route-a")),
        "expected cycle in proposal review, got {:#?}",
        reviewed.violations
    );
}

/// A19, A21: retiring an included route rejects `create_journey` (and new route publishes) at the
/// include group path with `IncludeInvalid`, writing nothing.
#[test]
fn retiring_included_route_rejects_journey_creation_and_new_publishes() {
    let records = support::seeded("product-launch");
    let records = apply_ok(
        &records,
        json!({
            "id": "p_retire",
            "target": {"route": "security-review"},
            "base_revision": 1,
            "mutations": [{"op": "set_route_retired", "retired": true}]
        }),
    );

    let journey_violations = apply_err(
        &records,
        json!({
            "id": "p_start",
            "target": {"journey": "j_retired"},
            "base_revision": 0,
            "mutations": [{
                "op": "create_journey",
                "name": "Blocked",
                "from": {"route": "product-launch", "version": 1}
            }]
        }),
    );
    assert!(
        journey_violations.iter().any(|v| {
            v.code == ViolationCode::IncludeInvalid
                && v.at.subject == Some(Subject::Node("n_data_protection".parse().unwrap()))
                && v.at.path.as_ref().map(ToString::to_string).as_deref() == Some("data-protection")
        }),
        "expected IncludeInvalid at data-protection, got {journey_violations:#?}"
    );

    let publish_violations = apply_err(
        &records,
        json!({
            "id": "p_new_outer",
            "target": {"route": "another-outer"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "Another"},
                {"op": "add_node", "node": {
                    "key": "n_dp", "id": "dp", "kind": "group", "title": "DP",
                    "includes": "security-review"
                }}
            ]
        }),
    );
    assert!(
        publish_violations
            .iter()
            .any(|v| v.code == ViolationCode::IncludeInvalid),
        "expected IncludeInvalid on new publish, got {publish_violations:#?}"
    );
}

/// A19, A21: hard deleting an included route is refused while another route version includes it;
/// deleting both in one deployment patch succeeds.
#[test]
fn hard_deleting_included_route_requires_deleting_including_route() {
    let records = support::seeded("product-launch");
    let refused = apply_err(
        &records,
        json!({
            "id": "p_del_inner",
            "target": "deployment",
            "base_revision": 1,
            "mutations": [{
                "op": "delete_route",
                "route": "security-review",
                "revision": 1
            }]
        }),
    );
    assert!(
        refused.iter().any(|v| {
            v.code == ViolationCode::RouteInUse
                && v.related
                    .contains(&Subject::Route("product-launch".parse().unwrap()))
        }),
        "expected DomainInUse naming product-launch, got {refused:#?}"
    );

    // Deleting both in one patch succeeds.
    let deleted = apply_ok(
        &records,
        json!({
            "id": "p_del_both",
            "target": "deployment",
            "base_revision": 1,
            "mutations": [
                {"op": "delete_route", "route": "product-launch", "revision": 1},
                {"op": "delete_route", "route": "security-review", "revision": 1}
            ]
        }),
    );
    assert!(
        !deleted
            .routes
            .contains_key(&"product-launch".parse().unwrap())
    );
    assert!(
        !deleted
            .routes
            .contains_key(&"security-review".parse().unwrap())
    );
}

/// A21: transitive includes (`c -> b -> security-review`) expand all levels; exceeding
/// `CONTAINMENT_DEPTH_MAX` is rejected with `LimitExceeded`.
#[test]
fn transitive_includes_expand_and_enforce_containment_depth_limit() {
    let records = support::seeded("security-review");
    let records = apply_ok(
        &records,
        json!({
            "id": "p_b",
            "target": {"route": "route-b"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "B"},
                {"op": "add_node", "node": {
                    "key": "n_b_inc", "id": "b-inc", "kind": "group", "title": "B inc",
                    "includes": "security-review"
                }}
            ]
        }),
    );
    let records = apply_ok(
        &records,
        json!({
            "id": "p_c",
            "target": {"route": "route-c"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "C"},
                {"op": "add_node", "node": {
                    "key": "n_c_inc", "id": "c-inc", "kind": "group", "title": "C inc",
                    "includes": "route-b"
                }}
            ]
        }),
    );
    let after = apply_ok(
        &records,
        json!({
            "id": "p_start",
            "target": {"journey": "j_trans"},
            "base_revision": 0,
            "mutations": [{
                "op": "create_journey",
                "name": "Transitive",
                "from": {"route": "route-c", "version": 1}
            }]
        }),
    );
    let graph = &after.journeys[&"j_trans".parse().unwrap()].graph;
    let _ = node_by_path(graph, "c-inc/b-inc/security-review/sensitivity");

    // Depth limit: build a deep route of depth 10 and include it under a depth-8 chain (> 16).
    let mut deep_muts = vec![json!({"op": "create_route", "name": "Deep"})];
    for i in 0..10 {
        let mut node = json!({
            "key": format!("n_d{i}"),
            "id": format!("d{i}"),
            "kind": "group",
            "title": format!("D{i}")
        });
        if i > 0 {
            node["parent"] = json!(format!("n_d{}", i - 1));
        }
        deep_muts.push(json!({"op": "add_node", "node": node}));
    }
    let records = apply_ok(
        &records,
        json!({
            "id": "p_deep",
            "target": {"route": "deep-inner"},
            "base_revision": 0,
            "mutations": deep_muts
        }),
    );
    let mut outer_muts = vec![json!({"op": "create_route", "name": "Too deep"})];
    for i in 0..8 {
        let mut node = json!({
            "key": format!("n_o{i}"),
            "id": format!("o{i}"),
            "kind": "group",
            "title": format!("O{i}")
        });
        if i > 0 {
            node["parent"] = json!(format!("n_o{}", i - 1));
        }
        if i == 7 {
            node["includes"] = json!("deep-inner");
        }
        outer_muts.push(json!({"op": "add_node", "node": node}));
    }
    let violations = apply_err(
        &records,
        json!({
            "id": "p_too_deep",
            "target": {"route": "too-deep"},
            "base_revision": 0,
            "mutations": outer_muts
        }),
    );
    assert!(
        violations
            .iter()
            .any(|v| v.code == ViolationCode::LimitExceeded),
        "expected LimitExceeded on deep include, got {violations:#?}"
    );
}

/// A21: diamond transitive includes (`c` includes `b` twice, `b` includes `a`) produce distinct
/// minted keys across both branches because each nested include hashes its minted `group_key`.
#[test]
fn diamond_transitive_includes_mint_distinct_keys_across_branches() {
    let records = apply_ok(
        &Records::default(),
        json!({
            "id": "p_a",
            "target": {"route": "diamond-a"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "A"},
                {"op": "add_node", "node": {
                    "key": "n_leaf", "id": "leaf", "kind": "action", "title": "Leaf work"
                }}
            ]
        }),
    );
    let records = apply_ok(
        &records,
        json!({
            "id": "p_b",
            "target": {"route": "diamond-b"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "B"},
                {"op": "add_node", "node": {
                    "key": "n_mid", "id": "mid", "kind": "group", "title": "Mid",
                    "includes": "diamond-a"
                }}
            ]
        }),
    );
    let records = apply_ok(
        &records,
        json!({
            "id": "p_c",
            "target": {"route": "diamond-c"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "C"},
                {"op": "add_node", "node": {
                    "key": "n_left", "id": "left", "kind": "group", "title": "Left",
                    "includes": "diamond-b"
                }},
                {"op": "add_node", "node": {
                    "key": "n_right", "id": "right", "kind": "group", "title": "Right",
                    "includes": "diamond-b"
                }}
            ]
        }),
    );
    let after = apply_ok(
        &records,
        json!({
            "id": "p_start",
            "target": {"journey": "j_diamond"},
            "base_revision": 0,
            "mutations": [{
                "op": "create_journey",
                "name": "Diamond",
                "from": {"route": "diamond-c", "version": 1}
            }]
        }),
    );
    let graph = &after.journeys[&"j_diamond".parse().unwrap()].graph;
    let left_mid = node_by_path(graph, "left/mid");
    let right_mid = node_by_path(graph, "right/mid");
    let left_leaf = node_by_path(graph, "left/mid/leaf");
    let right_leaf = node_by_path(graph, "right/mid/leaf");
    let keys: BTreeSet<&NodeKey> = [
        &left_mid.key,
        &right_mid.key,
        &left_leaf.key,
        &right_leaf.key,
    ]
    .into_iter()
    .collect();
    assert_eq!(
        keys.len(),
        4,
        "every minted node across both diamond branches must have a distinct key"
    );
}

/// A21: an included route's `final` milestone is stripped on copy in both `create_journey` and
/// `insert_route`.
#[test]
fn included_route_final_milestone_is_stripped_on_copy() {
    let records = apply_ok(
        &Records::default(),
        json!({
            "id": "p_fin",
            "target": {"route": "has-final"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "Has final"},
                {"op": "add_node", "node": {
                    "key": "n_done", "id": "done", "kind": "milestone", "title": "Inner final",
                    "final": true
                }}
            ]
        }),
    );
    let records = apply_ok(
        &records,
        json!({
            "id": "p_host",
            "target": {"route": "host-final"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "Host"},
                {"op": "add_node", "node": {
                    "key": "n_ship", "id": "ship", "kind": "milestone", "title": "Ship",
                    "final": true
                }},
                {"op": "add_node", "node": {
                    "key": "n_inc", "id": "inc", "kind": "group", "title": "Included",
                    "includes": "has-final"
                }}
            ]
        }),
    );

    // 1. create_journey: host keeps final, included milestone has is_final == false.
    let created = apply_ok(
        &records,
        json!({
            "id": "p_create",
            "target": {"journey": "j_fin"},
            "base_revision": 0,
            "mutations": [{
                "op": "create_journey",
                "name": "Fin",
                "from": {"route": "host-final", "version": 1}
            }]
        }),
    );
    let graph = &created.journeys[&"j_fin".parse().unwrap()].graph;
    assert!(matches!(
        graph.nodes.get(&"n_ship".parse().unwrap()).unwrap().payload,
        Payload::Milestone(ref m) if m.is_final
    ));
    assert!(matches!(
        node_by_path(graph, "inc/done").payload,
        Payload::Milestone(ref m) if !m.is_final
    ));

    // 2. insert_route into an empty journey: copied milestone has is_final == false.
    let empty = apply_ok(
        &records,
        json!({
            "id": "p_empty",
            "target": {"journey": "j_ins_fin"},
            "base_revision": 0,
            "mutations": [{"op": "create_journey", "name": "Empty"}]
        }),
    );
    let inserted = apply_ok(
        &empty,
        json!({
            "id": "p_ins",
            "target": {"journey": "j_ins_fin"},
            "base_revision": 1,
            "mutations": [{
                "op": "insert_route",
                "insertion": "i_fin",
                "route": {"route": "has-final", "version": 1}
            }]
        }),
    );
    let ins_graph = &inserted.journeys[&"j_ins_fin".parse().unwrap()].graph;
    assert!(matches!(
        node_by_path(ins_graph, "done").payload,
        Payload::Milestone(ref m) if !m.is_final
    ));
}

/// A1a, A21: setting `includes` on a journey group or on a non-empty route group is rejected.
#[test]
fn includes_rejected_on_journey_group_and_non_empty_route_group() {
    let records = support::seeded("security-review");
    let records = apply_ok(
        &records,
        json!({
            "id": "p_j",
            "target": {"journey": "j_no_inc"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_journey", "name": "No includes"},
                {"op": "add_node", "node": {
                    "key": "n_g", "id": "g", "kind": "group", "title": "Group"
                }}
            ]
        }),
    );
    let journey_err = apply_err(
        &records,
        json!({
            "id": "p_set_inc",
            "target": {"journey": "j_no_inc"},
            "base_revision": 1,
            "mutations": [{
                "op": "set_node_field",
                "node": "n_g",
                "value": {"includes": "security-review"}
            }]
        }),
    );
    assert!(
        journey_err
            .iter()
            .any(|v| v.code == ViolationCode::IncludeInvalid),
        "expected IncludeInvalid on journey set_node_field, got {journey_err:#?}"
    );

    let non_empty_err = apply_err(
        &records,
        json!({
            "id": "p_non_empty",
            "target": {"route": "non-empty"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_route", "name": "Non empty"},
                {"op": "add_node", "node": {
                    "key": "n_g", "id": "g", "kind": "group", "title": "Group",
                    "includes": "security-review"
                }},
                {"op": "add_node", "node": {
                    "key": "n_child", "id": "child", "parent": "n_g",
                    "kind": "action", "title": "Child"
                }}
            ]
        }),
    );
    assert!(
        non_empty_err
            .iter()
            .any(|v| v.code == ViolationCode::IncludeInvalid),
        "expected IncludeInvalid on non-empty include group, got {non_empty_err:#?}"
    );
}

/// B13, A21: `insert_route` of `product-launch` into an empty journey expands `security-review`.
#[test]
fn insert_route_expands_included_routes() {
    let records = support::seeded("product-launch");
    let records = apply_ok(
        &records,
        json!({
            "id": "p_empty",
            "target": {"journey": "j_ins"},
            "base_revision": 0,
            "mutations": [{"op": "create_journey", "name": "Empty"}]
        }),
    );
    let after = apply_ok(
        &records,
        json!({
            "id": "p_insert_pl",
            "target": {"journey": "j_ins"},
            "base_revision": 1,
            "mutations": [{
                "op": "insert_route",
                "insertion": "i_pl",
                "route": {"route": "product-launch", "version": 1}
            }]
        }),
    );
    let graph = &after.journeys[&"j_ins".parse().unwrap()].graph;
    let copied_root = node_by_path(graph, "data-protection/security-review");
    assert_eq!(
        copied_root.from_route,
        Some(Lineage {
            route: "security-review".parse().unwrap(),
            version: VersionNumber::FIRST,
        })
    );
    let _ = node_by_path(graph, "data-protection/security-review/sensitivity");
    let dp = node_by_path(graph, "data-protection");
    assert_eq!(dp.payload.includes(), None);
}

/// J3, A21: replaying the `product-launch` creation event produces the exact same journey even
/// after `security-review` publishes version 2 (replay never re-resolves "latest").
#[test]
fn replay_preserves_expanded_nodes_without_reresolving_latest() {
    let initial = support::seeded("product-launch");
    let scenario = support::scenario("product-launch");
    let step1 = &scenario.steps.as_slice()[0];
    let applied = apply(&initial, &step1.patch, &support::inputs(step1)).unwrap();

    // Publish security-review v2 on a copy of initial records.
    let with_v2 = apply_ok(
        &initial,
        json!({
            "id": "p_sr_v2",
            "target": {"route": "security-review"},
            "base_revision": 1,
            "mutations": [{
                "op": "add_node",
                "node": {
                    "key": "n_extra", "id": "extra", "parent": "n_review",
                    "kind": "action", "title": "Extra check"
                }
            }]
        }),
    );
    let replayed = replay(&with_v2, applied.events());
    assert_eq!(
        replayed.journeys[&"j_launch".parse().unwrap()],
        applied.records().journeys[&"j_launch".parse().unwrap()]
    );
}

/// A13, A21: a route file YAML with `includes` round-trips byte-for-byte.
#[test]
fn route_file_with_includes_round_trips_byte_for_byte() {
    let file = support::route_file("product-launch").unwrap();
    let graph = from_file(&file, &mut SequentialKeys::default()).unwrap();
    let heading = RouteHeading {
        route: file.route.clone(),
        name: file.name.clone(),
        description: file.description.clone(),
        extends: file.extends,
    };
    let exported = export(&graph, &heading);
    let first_yaml = to_yaml(&exported).unwrap();
    assert!(
        first_yaml.contains("includes: security-review"),
        "exported YAML must include `includes: security-review`:\n{first_yaml}"
    );
    let reparsed: RouteFile = from_yaml(&first_yaml).unwrap();
    let regraph = from_file(&reparsed, &mut SequentialKeys::default()).unwrap();
    let second_yaml = to_yaml(&export(&regraph, &heading)).unwrap();
    assert_eq!(first_yaml, second_yaml);
}
