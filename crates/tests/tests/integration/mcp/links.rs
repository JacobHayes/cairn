//! The links in answers (C16): each answer about a journey, a route, a node or a proposal
//! carries the absolute address of the page that shows it, which the app's router resolves:
//! the public URL, then a path matching the pattern of its kind with the ids it is about.
#![cfg(test)]

use serde_json::{Value, json};

use crate::mcp::support::{PUBLIC_URL, World, agent, user};

/// Whether `url` is `PUBLIC_URL` followed by `expected_path`.
#[track_caller]
fn assert_url(url: &Value, expected_path: &str) {
    let origin = PUBLIC_URL.trim_end_matches('/');
    let expected = format!("{origin}{expected_path}");
    assert_eq!(url.as_str(), Some(expected.as_str()));
}

/// A proposal to a journey, to a route it creates and to the deployment is linked to under its
/// own destination's pattern, by the write that drafted it (and by its resubmission), by the
/// listing and by the read: one address each.
#[tokio::test]
async fn a_proposal_is_linked_under_its_destination() {
    let world = World::new();
    let ann = user("u_ann");
    let helper = agent("ag_helper", "u_ann");
    world.vendor_journey().await;
    let deployment = world.service.deployment().await.unwrap().revision.get();
    let drafts = [
        (
            "pr_workload",
            json!({ "journey": "j_vendor_eval" }),
            json!({ "target": { "journey": "j_vendor_eval" }, "base_revision": 1,
                "patch_id": "p_workload", "note": "Break the workload down",
                "proposal": "pr_workload", "mutations": [{ "op": "add_node", "node": {
                    "key": "n_workload_ingest", "id": "ingest", "parent": "n_workload",
                    "kind": "deliverable", "title": "The ingest workload" } }] }),
            "/journeys/j_vendor_eval/proposals/pr_workload",
        ),
        (
            "pr_saved",
            json!({ "route": "saved" }),
            json!({ "target": { "route": "saved" }, "base_revision": 0, "patch_id": "p_saved",
                "note": "A new route", "proposal": "pr_saved",
                "mutations": [{ "op": "create_route", "name": "Saved" }] }),
            "/routes/saved/proposals/pr_saved",
        ),
        (
            "pr_person",
            json!("deployment"),
            json!({ "target": "deployment", "base_revision": deployment, "patch_id": "p_person",
                "note": "Add a person", "proposal": "pr_person", "mutations": [
                    { "op": "create_identity", "identity": { "key": "who_p9n2x7k4q8r3t5vw",
                        "name": "Pat" } }] }),
            "/identities/proposals/pr_person",
        ),
    ];
    for (id, destination, write, expected) in drafts {
        let saved = world.ok(&helper, "apply_patch", write.clone()).await;
        assert_url(&saved["url"], expected);
        let again = world.ok(&helper, "apply_patch", write).await;
        assert_eq!(again["status"], "already_saved");
        assert_eq!(again["url"], saved["url"], "a receipt names the page too");

        let listed = world
            .ok(
                &ann,
                "list_proposals",
                json!({ "scope": "destination", "destination": destination }),
            )
            .await;
        let row = listed["proposals"]
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["id"] == id)
            .unwrap_or_else(|| panic!("{id} is listed"));
        assert_url(&row["url"], expected);
        for review in [false, true] {
            let read = json!({ "proposal": id, "review": review });
            let read = world.ok(&ann, "get_proposal", read).await;
            assert_url(&read["proposal"]["url"], expected);
        }
    }
}

/// An applied write answers the page of what it wrote (a journey's, a route's); a write to the
/// deployment has none.
#[tokio::test]
async fn an_applied_write_is_linked_to_its_target() {
    let world = World::new();
    let ann = user("u_ann");
    world.vendor_journey().await;
    let start = json!({ "journey": "j_vendor_eval", "patch_id": "p_start", "base_revision": 1,
        "mutations": [{ "op": "transition", "node": "n_plan", "transition": "start" }] });
    let applied = world.ok(&ann, "update_journey_state", start).await;
    assert_eq!(applied["status"], "applied");
    assert_url(&applied["url"], "/journeys/j_vendor_eval");

    let route = json!({ "target": { "route": "saved" }, "base_revision": 0, "patch_id": "p_route",
        "mutations": [{ "op": "create_route", "name": "Saved" }] });
    let created = world.ok(&ann, "apply_patch", route).await;
    assert_url(&created["url"], "/routes/saved");

    let deployment = world.service.deployment().await.unwrap().revision.get();
    let person = json!({ "change": { "create": { "identity": {
        "key": "who_p9n2x7k4q8r3t5vw", "name": "Pat" } } },
        "patch_id": "p_pat", "base_revision": deployment });
    let identity = world.ok(&ann, "manage_identity", person).await;
    assert_eq!(identity["status"], "applied");
    assert_eq!(
        identity.get("url"),
        None,
        "the deployment has no page to link"
    );
}

/// A journey, a node, a route (at the version asked for) and each row of the two indexes are
/// linked to their own page; a list of nodes carries none.
#[tokio::test]
async fn reads_link_the_journey_the_node_and_the_route() {
    let world = World::new();
    let ann = user("u_ann");
    world.vendor_journey().await;

    let snapshot = world
        .ok(&ann, "get_snapshot", json!({ "journey": "j_vendor_eval" }))
        .await;
    assert_url(&snapshot["url"], "/journeys/j_vendor_eval");

    let node = json!({ "journey": "j_vendor_eval", "node": "n_plan" });
    let node = world.ok(&ann, "get_node", node).await;
    assert_url(&node["url"], "/journeys/j_vendor_eval/nodes/n_plan");
    let removal = json!({ "journey": "j_vendor_eval", "node": "n_plan", "removal": true });
    let removal = world.ok(&ann, "get_node", removal).await;
    assert_eq!(removal.get("url"), None, "a removal is not the node's page");

    let journeys = world.ok(&ann, "list_journeys", json!({})).await;
    assert_url(&journeys["journeys"][0]["url"], "/journeys/j_vendor_eval");
    let routes = world.ok(&ann, "list_routes", json!({})).await;
    assert_url(&routes["routes"][0]["url"], "/routes/vendor-evaluation");

    let draft = json!({ "route": "vendor-evaluation" });
    let draft = world.ok(&ann, "get_route", draft).await;
    assert_url(&draft["url"], "/routes/vendor-evaluation");
    let version = json!({ "route": "vendor-evaluation", "version": 1 });
    let version = world.ok(&ann, "get_route", version).await;
    assert_url(&version["url"], "/routes/vendor-evaluation?version=1");

    let nodes = world
        .ok(&ann, "list_nodes", json!({ "journey": "j_vendor_eval" }))
        .await;
    for row in nodes["items"].as_array().unwrap() {
        assert_eq!(row.get("url"), None, "rows stay within their byte budget");
    }
}
