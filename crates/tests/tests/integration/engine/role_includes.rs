//! Role inclusion (A6, E2, E3, E4, E5, G3, J3): multi-valued roles including other roles one
//! level deep, live union derivation, `"mine"`, message drafts, validation rejections, cascade
//! removal, round-trip export, route insertion/composition, and save-as-route.
#![cfg(test)]
#![allow(clippy::unwrap_used, clippy::too_many_lines)]

use std::collections::BTreeSet;

use cairn_engine::format::RouteHeading;
use cairn_engine::{
    ApplyInputs, DerivedJourney, DraftContext, Records, export, from_file, plan_removal, replay,
    save_as_route,
};
use cairn_schema::{
    Actor, AttachmentKey, DanglingKind, Domain, IdentityKey, KindKey, Lineage, ListFlag, ListQuery,
    NodeKey, Patch, Rejection, RemovalTarget, RenderedSegment, ResourceContent, RoleKey, RouteFile,
    RouteId, SequentialKeys, VersionNumber, ViolationCode, from_yaml, to_yaml,
};
use serde_json::json;

use super::support::{self, apply};

const HIRING_MANAGER: &str = "who_b6r2vz4jhs7cnqe3";
const PANEL_1: &str = "who_c5y3tw7ldp2aoxgm";
const PANEL_2: &str = "who_f2q5nr7xbd3kwzh4";
const PANEL_3: &str = "who_k3d7qm2xw5tn6pfa";
const EXTRA: &str = "who_d4m6uk2eqf5rbhzs";

fn inputs() -> ApplyInputs {
    ApplyInputs {
        today: "2026-10-06".parse().unwrap(),
        at: "2026-10-06T12:00:00Z".parse().unwrap(),
        actor: serde_json::from_value::<Actor>(json!({"user": "u_ben"})).unwrap(),
        note: None,
    }
}

fn id_set(keys: &[&str]) -> BTreeSet<IdentityKey> {
    keys.iter().map(|key| key.parse().unwrap()).collect()
}

fn role(key: &str) -> RoleKey {
    key.parse().unwrap()
}

fn kind(key: &str) -> KindKey {
    key.parse().unwrap()
}

fn node(key: &str) -> NodeKey {
    key.parse().unwrap()
}

fn apply_ok(records: &Records, value: serde_json::Value) -> Records {
    let patch: Patch = serde_json::from_value(value).unwrap();
    let applied = apply(records, &patch, &inputs())
        .unwrap_or_else(|rejection| panic!("expected apply to succeed, got {rejection:#?}"));
    let next = applied.records().clone();
    // J3: verify replay equality at every step.
    let replayed = replay(records, applied.events());
    assert_eq!(replayed, next, "replay must equal apply");
    next
}

fn apply_err(records: &Records, value: serde_json::Value) -> Vec<cairn_schema::Violation> {
    let patch: Patch = serde_json::from_value(value).unwrap();
    match apply(records, &patch, &inputs()) {
        Err(Rejection::Invalid { violations }) => violations.as_slice().to_vec(),
        other => panic!("expected Invalid rejection, got {other:#?}"),
    }
}

/// A6, E2, E3, E4, E5, G3, J3: end-to-end role inclusion scenario on `hiring-loop`.
#[test]
fn role_includes_hiring_loop_scenario() {
    // r_hiring_team sorts before r_panel, catching any single-pass key-order bug.
    assert!(role("r_hiring_team") < role("r_panel"));

    let mut records = support::seeded("hiring-loop");

    // Step 1: start journey and fill hiring_manager directly.
    records = apply_ok(
        &records,
        json!({
            "id": "p_ri_01",
            "target": {"journey": "j_ri"},
            "base_revision": 0,
            "deployment_revision": 1,
            "mutations": [
                {"op": "create_journey", "name": "Role includes test", "from": {"route": "hiring-loop", "version": 1}},
                {"op": "fill_role", "role": "r_hiring_manager", "identities": [HIRING_MANAGER]}
            ]
        }),
    );

    let derived = support::derived(&records, "j_ri");
    let p = derived.participation();
    assert_eq!(p.own_members(&role("r_hiring_team")), &id_set(&[]));
    assert_eq!(
        p.members(&role("r_hiring_team")),
        &id_set(&[HIRING_MANAGER])
    );
    assert_eq!(
        p.identities(&node("n_make_offer"), &kind("k_informed")),
        &id_set(&[HIRING_MANAGER])
    );

    // Step 2: answer n_choose_panel -> make-offer informed gains panel members + hiring_manager.
    records = apply_ok(
        &records,
        json!({
            "id": "p_ri_02",
            "target": {"journey": "j_ri"},
            "base_revision": 1,
            "deployment_revision": 1,
            "mutations": [
                {
                    "op": "answer",
                    "decision": "n_choose_panel",
                    "value": {"identity_list": [PANEL_1, PANEL_2, PANEL_3]}
                }
            ]
        }),
    );

    let derived = support::derived(&records, "j_ri");
    let p = derived.participation();
    let expected_union = id_set(&[HIRING_MANAGER, PANEL_1, PANEL_2, PANEL_3]);
    assert_eq!(p.own_members(&role("r_hiring_team")), &id_set(&[]));
    assert_eq!(p.members(&role("r_hiring_team")), &expected_union);
    assert_eq!(
        p.identities(&node("n_make_offer"), &kind("k_informed")),
        &expected_union
    );

    // Step 3: direct-fill hiring_team with an extra person -> own_members has extra, members has 5.
    records = apply_ok(
        &records,
        json!({
            "id": "p_ri_03",
            "target": {"journey": "j_ri"},
            "base_revision": 2,
            "deployment_revision": 1,
            "mutations": [
                {"op": "fill_role", "role": "r_hiring_team", "identities": [EXTRA]}
            ]
        }),
    );

    let derived = support::derived(&records, "j_ri");
    let p = derived.participation();
    assert_eq!(p.own_members(&role("r_hiring_team")), &id_set(&[EXTRA]));
    assert_eq!(
        p.members(&role("r_hiring_team")),
        &id_set(&[HIRING_MANAGER, PANEL_1, PANEL_2, PANEL_3, EXTRA])
    );

    // Step 4: clear direct fill -> removes only the extra person.
    records = apply_ok(
        &records,
        json!({
            "id": "p_ri_04",
            "target": {"journey": "j_ri"},
            "base_revision": 3,
            "mutations": [
                {"op": "clear_role_fill", "role": "r_hiring_team"}
            ]
        }),
    );

    let derived = support::derived(&records, "j_ri");
    let p = derived.participation();
    assert_eq!(p.own_members(&role("r_hiring_team")), &id_set(&[]));
    assert_eq!(p.members(&role("r_hiring_team")), &expected_union);

    // E4: a panel member's "mine" includes make-offer (panel member does NOT own make-offer).
    let graph = support::journey_graph(&records, "j_ri");
    let dj = DerivedJourney::new(&graph, &derived);
    let mine_query = ListQuery {
        flags: BTreeSet::from([ListFlag::Mine]),
        ..ListQuery::default()
    };
    let page = dj.list(&mine_query, &id_set(&[PANEL_1])).unwrap();
    let mine_keys: BTreeSet<_> = page.rows.iter().map(|row| row.key.clone()).collect();
    assert!(
        mine_keys.contains(&node("n_make_offer")),
        "panel member's mine should include n_make_offer, got {mine_keys:?}"
    );

    // G3: a message draft using {{roles.r_hiring_team.name}} renders every union member's name.
    records = apply_ok(
        &records,
        json!({
            "id": "p_ri_05",
            "target": {"journey": "j_ri"},
            "base_revision": 4,
            "mutations": [
                {
                    "op": "add_resource",
                    "node": "n_make_offer",
                    "resource": {
                        "key": "a_notify",
                        "title": "Notify team",
                        "message_draft": "Looping in {{roles.r_hiring_team.name}}."
                    }
                }
            ]
        }),
    );
    let graph = support::journey_graph(&records, "j_ri");
    let derived = support::derived(&records, "j_ri");
    let dj = DerivedJourney::new(&graph, &derived);
    let header = &records
        .journeys
        .get(&"j_ri".parse().unwrap())
        .unwrap()
        .header;
    let att_key: AttachmentKey = "a_notify".parse().unwrap();
    let template = match &graph
        .document()
        .nodes
        .get(&node("n_make_offer"))
        .unwrap()
        .resources
        .as_slice()
        .iter()
        .find(|r| r.key == att_key)
        .unwrap()
        .content
    {
        ResourceContent::MessageDraft(draft) => draft,
        other => panic!("expected message draft, got {other:?}"),
    };
    let rendered = dj.render_draft(
        template,
        &DraftContext {
            header,
            url: None,
            deployment: &records.deployment,
        },
    );
    let rendered_text: String = rendered
        .segments
        .iter()
        .filter_map(|segment| match segment {
            RenderedSegment::Text(text) => Some(text.as_str()),
            RenderedSegment::Missing { .. } => None,
        })
        .collect();
    for id_key in [HIRING_MANAGER, PANEL_1, PANEL_2, PANEL_3] {
        let name = records
            .deployment
            .identities
            .get(&id_key.parse().unwrap())
            .unwrap()
            .name
            .as_ref()
            .unwrap()
            .as_str();
        assert!(
            rendered_text.contains(name),
            "rendered draft {rendered_text:?} should contain {name}",
        );
    }

    // Step 6: reopen n_choose_panel -> hiring_team drops back to only hiring_manager.
    records = apply_ok(
        &records,
        json!({
            "id": "p_ri_06",
            "target": {"journey": "j_ri"},
            "base_revision": 5,
            "mutations": [
                {"op": "transition", "node": "n_choose_panel", "transition": "reopen"}
            ]
        }),
    );
    let derived = support::derived(&records, "j_ri");
    let p = derived.participation();
    assert_eq!(
        p.members(&role("r_hiring_team")),
        &id_set(&[HIRING_MANAGER])
    );
    assert_eq!(
        p.identities(&node("n_make_offer"), &kind("k_informed")),
        &id_set(&[HIRING_MANAGER])
    );

    // Step 7: rejections in one patch listing every violation.
    let violations = apply_err(
        &records,
        json!({
            "id": "p_ri_bad",
            "target": {"journey": "j_ri"},
            "base_revision": 6,
            "mutations": [
                // Single role with includes -> RoleIncludesNeedsMulti
                {"op": "add_role", "role": {"key": "r_single_inc", "id": "single_inc", "multi": false, "includes": ["r_hiring_manager"]}},
                // Self-include -> RoleIncludesItself
                {"op": "add_role", "role": {"key": "r_self_inc", "id": "self_inc", "multi": true, "includes": ["r_self_inc"]}},
                // Nested include -> RoleIncludesNested (r_hiring_team has includes)
                {"op": "add_role", "role": {"key": "r_nested_inc", "id": "nested_inc", "multi": true, "includes": ["r_hiring_team"]}},
                // Unknown role key -> UnresolvedReference
                {"op": "add_role", "role": {"key": "r_missing_inc", "id": "missing_inc", "multi": true, "includes": ["r_does_not_exist"]}},
                // Removing r_panel without editing r_hiring_team -> StillReferenced
                {"op": "set_node_field", "node": "n_choose_panel", "value": {"fills_role": null}},
                {"op": "clear_participation", "node": "n_interviews", "kind": "k_interviewer"},
                {"op": "remove_role", "role": "r_panel"}
            ]
        }),
    );
    let codes: BTreeSet<ViolationCode> = violations.iter().map(|v| v.code).collect();
    for expected in [
        ViolationCode::RoleIncludesNeedsMulti,
        ViolationCode::RoleIncludesItself,
        ViolationCode::RoleIncludesNested,
        ViolationCode::UnresolvedReference,
        ViolationCode::StillReferenced,
    ] {
        assert!(
            codes.contains(&expected),
            "expected {expected:?} in violations: {violations:#?}"
        );
    }

    // Step 8: cascade removal plan for r_panel emits DanglingKind::RoleInclude and applies cleanly.
    let doc = &records
        .journeys
        .get(&"j_ri".parse().unwrap())
        .unwrap()
        .graph;
    let plan = plan_removal(doc, &RemovalTarget::Role(role("r_panel"))).unwrap();
    assert!(
        plan.dangling
            .iter()
            .any(|d| d.what == DanglingKind::RoleInclude),
        "expected RoleInclude dangling entry in {plan:#?}"
    );
    let mut mutations: Vec<cairn_schema::Mutation> =
        plan.dangling.into_iter().map(|d| d.mutation).collect();
    mutations.push(cairn_schema::Mutation::RemoveRole {
        role: role("r_panel"),
    });
    let cascade_patch = Patch {
        id: "p_ri_cascade".parse().unwrap(),
        target: cairn_schema::PatchTarget::Journey("j_ri".parse().unwrap()),
        base_revision: records
            .journeys
            .get(&"j_ri".parse().unwrap())
            .unwrap()
            .revision,
        deployment_revision: None,
        mutations: cairn_schema::Mutations::new(mutations).unwrap(),
    };
    let applied = apply(&records, &cascade_patch, &inputs())
        .unwrap_or_else(|rejection| panic!("cascade removal failed: {rejection:#?}"));
    let next = applied.records();
    let replayed = replay(&records, applied.events());
    assert_eq!(&replayed, next);
    let team = next
        .journeys
        .get(&"j_ri".parse().unwrap())
        .unwrap()
        .graph
        .roles
        .get(&role("r_hiring_team"))
        .unwrap();
    assert!(!team.includes.as_set().contains(&role("r_panel")));
    assert!(team.includes.as_set().contains(&role("r_hiring_manager")));
}

/// A13: `fixtures/hiring-loop/route.yaml` exports byte-for-byte identically.
#[test]
fn hiring_loop_route_file_round_trips_byte_for_byte() {
    let raw = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/hiring-loop/route.yaml"),
    )
    .unwrap();
    let file: RouteFile = from_yaml(&raw).unwrap();
    let graph = from_file(&file, &mut SequentialKeys::default()).unwrap();
    let heading = RouteHeading {
        route: file.route.clone(),
        name: file.name.clone(),
        description: file.description.clone(),
        extends: file.extends,
    };
    let exported = export(&graph, &heading);
    let exported_yaml = to_yaml(&exported).unwrap();
    let reimported = from_file(
        &from_yaml(&exported_yaml).unwrap(),
        &mut SequentialKeys::default(),
    )
    .unwrap_or_else(|violations| panic!("reimport failed: {violations:#?}"));
    assert_eq!(reimported.document(), graph.document());
    let reexported_yaml = to_yaml(&export(&reimported, &heading)).unwrap();
    assert_eq!(reexported_yaml, exported_yaml);
    assert!(
        exported_yaml.contains("  includes:\n  - hiring_manager\n  - panel\n"),
        "expected canonical includes in exported YAML:\n{exported_yaml}"
    );
}

/// A6, A21, B13: route insertion translates role includes, and automatic route composition
/// switches colliding roles to Add so `compose::expand` never fails with `RoleIncludesNested`.
#[test]
fn compose_expand_avoids_nested_role_includes() {
    let mut records = Records::default();

    // Child route: role `all` includes role `team` (leaf).
    let child_yaml = "\
format: 1
route: child-route
name: Child route
roles:
- key: r_c_all
  id: all
  title: All
  multi: true
  includes:
  - team
- key: r_c_team
  id: team
  title: Team
  multi: true
nodes:
- key: n_c_work
  id: work
  kind: action
  title: Child work
";
    let child_file: RouteFile = from_yaml(child_yaml).unwrap();
    let child_graph = from_file(&child_file, &mut SequentialKeys::default()).unwrap();
    let mut child_mutations = vec![cairn_schema::Mutation::CreateRoute {
        name: child_file.name.clone(),
        description: None,
    }];
    child_mutations.extend(cairn_engine::format::plan(None, child_graph.document()));
    let child_patch = Patch {
        id: "p_child".parse().unwrap(),
        target: cairn_schema::PatchTarget::Route("child-route".parse().unwrap()),
        base_revision: cairn_schema::Revision::NONE,
        deployment_revision: None,
        mutations: cairn_schema::Mutations::new(child_mutations).unwrap(),
    };
    records = apply(&records, &child_patch, &inputs())
        .unwrap()
        .records()
        .clone();

    // Host route: role `team` already includes `lead`, AND has a group that includes `child-route`!
    // Without plan_insertion's nesting avoidance, child's `team` would map to host's `team`
    // (which includes `lead`), making `all -> team -> lead` fail with RoleIncludesNested.
    let host_yaml = "\
format: 1
route: host-route
name: Host route
roles:
- key: r_h_lead
  id: lead
  title: Lead
- key: r_h_team
  id: team
  title: Team
  multi: true
  includes:
  - lead
nodes:
- key: n_h_inc
  id: included
  kind: group
  title: Included
  includes: child-route
";
    let host_file: RouteFile = from_yaml(host_yaml).unwrap();
    let host_graph = from_file(&host_file, &mut SequentialKeys::default()).unwrap();
    let mut host_mutations = vec![cairn_schema::Mutation::CreateRoute {
        name: host_file.name.clone(),
        description: None,
    }];
    host_mutations.extend(cairn_engine::format::plan(None, host_graph.document()));
    let host_patch = Patch {
        id: "p_host".parse().unwrap(),
        target: cairn_schema::PatchTarget::Route("host-route".parse().unwrap()),
        base_revision: cairn_schema::Revision::NONE,
        deployment_revision: None,
        mutations: cairn_schema::Mutations::new(host_mutations).unwrap(),
    };
    records = apply(&records, &host_patch, &inputs())
        .unwrap()
        .records()
        .clone();

    // Starting a journey from host-route expands child-route automatically and succeeds!
    records = apply_ok(
        &records,
        json!({
            "id": "p_j_compose",
            "target": {"journey": "j_compose"},
            "base_revision": 0,
            "mutations": [
                {
                    "op": "create_journey",
                    "name": "Composed journey",
                    "from": {"route": "host-route", "version": 1}
                }
            ]
        }),
    );

    let journey_graph = &records
        .journeys
        .get(&"j_compose".parse().unwrap())
        .unwrap()
        .graph;
    // The expanded graph has 4 roles: host's `lead`, host's `team`, and minted `all` + `team-2`.
    assert_eq!(journey_graph.roles.len(), 4);
    let minted_all = journey_graph
        .roles
        .values()
        .find(|r| r.id.as_str() == "all")
        .unwrap();
    assert_eq!(minted_all.includes.len(), 1);
    let included_key = minted_all.includes.iter().next().unwrap();
    // It must include the freshly minted leaf `team-2`, NOT host's `r_h_team`.
    assert_ne!(included_key, &role("r_h_team"));
    assert!(
        journey_graph
            .roles
            .get(included_key)
            .unwrap()
            .includes
            .is_empty()
    );
    // And the expanded graph derives cleanly without validation errors.
    let _ = support::derived(&records, "j_compose");
}

/// B8: saving a journey with an including role preserves its `includes` and included roles.
#[test]
fn save_as_route_preserves_role_includes() {
    let mut records = support::seeded("hiring-loop");
    records = apply_ok(
        &records,
        json!({
            "id": "p_save_01",
            "target": {"journey": "j_save"},
            "base_revision": 0,
            "deployment_revision": 1,
            "mutations": [
                {"op": "create_journey", "name": "Saved hiring", "from": {"route": "hiring-loop", "version": 1}}
            ]
        }),
    );
    let route_id: RouteId = "saved-hiring".parse().unwrap();
    let title = "Saved hiring".parse().unwrap();
    let draft = save_as_route(
        &records,
        &"j_save".parse().unwrap(),
        &route_id,
        Some(&title),
        &inputs(),
    )
    .unwrap();
    let resolved = cairn_engine::proposal::resolve_partial(&draft, None);
    let patch = Patch {
        id: "p_save_apply".parse().unwrap(),
        target: cairn_schema::PatchTarget::Route(route_id.clone()),
        base_revision: cairn_schema::Revision::NONE,
        deployment_revision: None,
        mutations: cairn_schema::Mutations::new(resolved.mutations).unwrap(),
    };
    let next = apply(&records, &patch, &inputs()).unwrap();
    let saved = next
        .records()
        .versions
        .get(&Lineage {
            route: route_id.clone(),
            version: VersionNumber::FIRST,
        })
        .unwrap();
    let team = saved.graph.roles.get(&role("r_hiring_team")).unwrap();
    assert!(team.includes.as_set().contains(&role("r_hiring_manager")));
    assert!(team.includes.as_set().contains(&role("r_panel")));
    assert!(saved.graph.roles.get(&role("r_hiring_manager")).is_some());
    assert!(saved.graph.roles.get(&role("r_panel")).is_some());
    // Also verify Domain::Route target compiles cleanly.
    let _ = Domain::Route(route_id);
}

/// B13, A6: direct `insert_route` with omitted `roles` avoids nested role includes via the
/// shared default role mapping, and mapping two included roles onto the same existing host
/// role deduplicates `includes` instead of erasing it.
#[test]
fn direct_insert_route_avoids_nesting_and_deduplicates_includes() {
    let mut records = Records::default();

    // Child route: role `all` includes `a` and `b` (both multi leaf roles; `a` shares id `team`
    // with host's including role `r_h_team`).
    let child_yaml = "\
format: 1
route: child-dedup
name: Child dedup
roles:
- key: r_c_a
  id: team
  title: Team
  multi: true
- key: r_c_b
  id: peers
  title: Peers
  multi: true
- key: r_c_all
  id: everyone
  title: Everyone
  multi: true
  includes:
  - team
  - peers
nodes:
- key: n_c_step
  id: step
  kind: action
  title: Step
";
    let child_file: RouteFile = from_yaml(child_yaml).unwrap();
    let child_graph = from_file(&child_file, &mut SequentialKeys::default()).unwrap();
    let mut child_mutations = vec![cairn_schema::Mutation::CreateRoute {
        name: child_file.name.clone(),
        description: None,
    }];
    child_mutations.extend(cairn_engine::format::plan(None, child_graph.document()));
    let child_patch = Patch {
        id: "p_child_dedup".parse().unwrap(),
        target: cairn_schema::PatchTarget::Route("child-dedup".parse().unwrap()),
        base_revision: cairn_schema::Revision::NONE,
        deployment_revision: None,
        mutations: cairn_schema::Mutations::new(child_mutations).unwrap(),
    };
    records = apply(&records, &child_patch, &inputs())
        .unwrap()
        .records()
        .clone();

    // Host journey with `r_h_leaf` (multi leaf) and `r_h_team` (id `team`, includes `r_h_leaf`).
    records = apply_ok(
        &records,
        json!({
            "id": "p_host_j",
            "target": {"journey": "j_direct"},
            "base_revision": 0,
            "mutations": [
                {"op": "create_journey", "name": "Direct insert host"},
                {"op": "add_role", "role": {"key": "r_h_leaf", "id": "leaf", "title": "Leaf", "multi": true}},
                {"op": "add_role", "role": {"key": "r_h_team", "id": "team", "title": "Team", "multi": true, "includes": ["r_h_leaf"]}}
            ]
        }),
    );

    // 1. Direct `insert_route` with omitted `roles`: `r_c_a` (id `team`) must NOT map onto
    // `r_h_team` (which has non-empty includes); it must mint a fresh role so the patch succeeds.
    let after_default = apply_ok(
        &records,
        json!({
            "id": "p_ins_default",
            "target": {"journey": "j_direct"},
            "base_revision": 1,
            "mutations": [
                {
                    "op": "insert_route",
                    "insertion": "i_default",
                    "route": {"route": "child-dedup", "version": 1}
                }
            ]
        }),
    );
    let default_graph = &after_default.journeys[&"j_direct".parse().unwrap()].graph;
    let everyone = default_graph
        .roles
        .values()
        .find(|r| r.id.as_str() == "everyone")
        .unwrap();
    assert_eq!(everyone.includes.len(), 2);
    assert!(!everyone.includes.as_set().contains(&role("r_h_team")));

    // 2. Explicit `insert_route` mapping both `r_c_a` and `r_c_b` onto `r_h_leaf`:
    // `everyone.includes` must deduplicate to `[r_h_leaf]`, NOT be silently erased to empty.
    let after_dedup = apply_ok(
        &records,
        json!({
            "id": "p_ins_dedup",
            "target": {"journey": "j_direct"},
            "base_revision": 1,
            "mutations": [
                {
                    "op": "insert_route",
                    "insertion": "i_dedup",
                    "route": {"route": "child-dedup", "version": 1},
                    "roles": {
                        "r_c_a": {"existing": "r_h_leaf"},
                        "r_c_b": {"existing": "r_h_leaf"},
                        "r_c_all": "add"
                    }
                }
            ]
        }),
    );
    let dedup_graph = &after_dedup.journeys[&"j_direct".parse().unwrap()].graph;
    let everyone_dedup = dedup_graph
        .roles
        .values()
        .find(|r| r.id.as_str() == "everyone")
        .unwrap();
    assert_eq!(
        everyone_dedup.includes.as_set(),
        &BTreeSet::from([role("r_h_leaf")]),
        "deduplicating mapped includes must preserve r_h_leaf"
    );
}
