//! The proposal tools in process over the memory store (I6): a proposal created under the
//! agent's id, reviewed, and applied by its user, who is recorded as confirming it (H2); a
//! create resubmitted by id answers the proposal as it stands.
#![cfg(test)]

use crate::mcp::support;

use cairn_schema::limits::PAGE_ITEM_COUNT_MAX;
use serde_json::{Value, json};

use support::{World, agent, user};

/// `apply_patch` arguments writing `mutations` into proposal `pr_workload`, titled by the
/// note, drafted at the journey's revision 1.
fn proposing(patch_id: &str, mutations: &[Value]) -> Value {
    json!({ "target": { "journey": "j_vendor_eval" }, "base_revision": 1, "patch_id": patch_id,
        "note": "Break the workload down", "mutations": mutations, "proposal": "pr_workload" })
}

/// I6, H2: an agent drafts a breakdown into a proposal, adds to it, and its user reviews and
/// applies it; a resubmitted create is answered from its receipt.
#[tokio::test]
async fn a_proposal_is_drafted_extended_reviewed_and_applied() {
    let world = World::new();
    let ann = user("u_ann");
    world.vendor_journey().await;
    let helper = agent("ag_helper", "u_ann");
    let [ingest, query] = breakdown();
    let create = proposing("p_propose", &[ingest]);
    let created = world.ok(&helper, "apply_patch", create.clone()).await;
    assert_eq!(created["status"], "saved");
    assert_eq!(created["proposal"], "pr_workload");
    assert_eq!(created["revision"], 1);
    assert_eq!(
        created["destination"],
        json!({ "journey": "j_vendor_eval" })
    );
    assert_eq!(created["destination_revision"], 1);
    let held = world
        .ok(&ann, "get_proposal", json!({ "proposal": "pr_workload" }))
        .await;
    assert_eq!(held["proposal"]["proposing_agent"], "ag_helper");
    assert_eq!(held["proposal"]["title"], "Break the workload down");
    let again = world.ok(&helper, "apply_patch", create.clone()).await;
    assert_eq!(
        again["status"], "already_saved",
        "a resubmitted create is answered"
    );
    let snapshot = world
        .ok(&ann, "get_snapshot", json!({ "journey": "j_vendor_eval" }))
        .await;
    assert_eq!(snapshot["revision"], 1, "drafting moves nothing");

    let mut extend = proposing("p_extend", &[query]);
    extend["proposal_revision"] = json!(1);
    let extended = world.ok(&helper, "apply_patch", extend.clone()).await;
    assert_eq!(
        (&extended["status"], &extended["revision"]),
        (&json!("saved"), &json!(2))
    );
    let resent = world.ok(&helper, "apply_patch", extend).await;
    assert_eq!(resent["status"], "already_saved");
    let replayed = world.ok(&helper, "apply_patch", create).await;
    assert_eq!(
        replayed["status"], "already_saved",
        "a lost create's resubmission is answered after the proposal has grown"
    );

    let review = json!({ "proposal": "pr_workload", "review": true });
    let review = world.ok(&ann, "get_proposal", review).await;
    assert_eq!(review["review"].get("violations"), None);
    assert_eq!(
        review["proposal"]["outline"]["nodes_added"], 2,
        "both writes are in the proposal"
    );
    let apply = json!({ "proposal": "pr_workload", "reviewed_revision": 2, "patch_id": "p_apply" });
    let applied = world.ok(&ann, "apply_proposal", apply).await;
    assert_eq!(applied["revision"], 2);
    let held = world
        .ok(&ann, "get_proposal", json!({ "proposal": "pr_workload" }))
        .await;
    assert_eq!(held["proposal"]["status"], "applied");
}

/// Three writes to one proposal that drafts a new route: two groups, a group's two children
/// and an edge between them; then a rename, a move under the other group and a resource; then
/// the first child's removal with the edge into it.
fn fresh_route_writes() -> [serde_json::Value; 3] {
    let add = |key: &str, id: &str, kind: &str, title: &str, parent: Option<&str>| {
        let mut node = json!({ "key": key, "id": id, "kind": kind, "title": title });
        if let Some(parent) = parent {
            node["parent"] = json!(parent);
        }
        json!({ "op": "add_node", "node": node })
    };
    let write = |patch: &str, extra: serde_json::Value, mutations: serde_json::Value| {
        let mut call = json!({ "target": { "route": "fresh" }, "base_revision": 0,
            "patch_id": patch, "proposal": "pr_fresh", "mutations": mutations });
        for (key, value) in extra.as_object().into_iter().flatten() {
            call[key] = value.clone();
        }
        call
    };
    [
        write(
            "p_first",
            json!({ "note": "Draft a route" }),
            json!([
                { "op": "create_route", "name": "Fresh" },
                { "op": "open_draft", "source": "edit" },
                add("n_setup", "setup", "group", "Setup", None),
                add("n_testing", "testing", "group", "Testing", None),
                add("n_one", "one", "action", "One", Some("n_setup")),
                add("n_two", "two", "action", "Two", Some("n_setup")),
                { "op": "add_edge", "edge": { "node": "n_two", "requires": "n_one" } },
            ]),
        ),
        write(
            "p_second",
            json!({ "proposal_revision": 1 }),
            json!([
                { "op": "set_node_field", "node": "n_one", "value": { "title": "First" } },
                { "op": "set_node_field", "node": "n_two", "value": { "parent": "n_testing" } },
                { "op": "add_resource", "node": "n_two",
                  "resource": { "key": "a_two_tip", "tip": "Check the access first." } },
            ]),
        ),
        write(
            "p_third",
            json!({ "proposal_revision": 2 }),
            json!([{ "op": "remove_node", "removal": { "node": "n_one",
                "edges": [{ "node": "n_two", "requires": "n_one" }] } }]),
        ),
    ]
}

/// I6, C14: an agent drafts a new route (two groups, a group's two children, an edge between
/// them), then corrects it in two more writes with the writes it already knows: a rename, a
/// move under the other group, a resource, and the removal of the first child with the edge into
/// it. The stored draft holds only what survives, in its final form; it reviews clean and
/// applies.
#[tokio::test]
async fn a_new_routes_draft_is_corrected_into_its_end_state() {
    let world = World::new();
    let ann = user("u_ann");
    let helper = agent("ag_helper", "u_ann");
    for (at, call) in fresh_route_writes().into_iter().enumerate() {
        let saved = world.ok(&helper, "apply_patch", call).await;
        assert_eq!(saved["revision"], at + 1);
    }

    let held = world
        .ok(
            &ann,
            "get_proposal",
            json!({ "proposal": "pr_fresh", "mutations": true, "review": true }),
        )
        .await;
    assert_eq!(held["review"].get("violations"), None, "{held:#?}");
    let mutations = held["mutations"]["items"].as_array().unwrap();
    let ops: Vec<String> = mutations
        .iter()
        .map(|m| match m["op"].as_str().unwrap() {
            "add_node" => format!(
                "add {} under {} with {} resources and {} requires",
                m["node"]["key"],
                m["node"]["parent"],
                m["node"]["resources"].as_array().map_or(0, Vec::len),
                m["node"]["requires"].as_array().map_or(0, Vec::len)
            ),
            other => other.to_owned(),
        })
        .collect();
    assert_eq!(
        ops,
        [
            "create_route".to_owned(),
            "open_draft".to_owned(),
            r#"add "n_setup" under null with 0 resources and 0 requires"#.to_owned(),
            r#"add "n_testing" under null with 0 resources and 0 requires"#.to_owned(),
            r#"add "n_two" under "n_testing" with 1 resources and 0 requires"#.to_owned(),
        ],
        "{mutations:#?}"
    );

    let apply = json!({ "proposal": "pr_fresh", "reviewed_revision": 3, "patch_id": "p_apply" });
    world.ok(&ann, "apply_proposal", apply).await;
    let route = world
        .ok(&ann, "get_route", json!({ "route": "fresh" }))
        .await;
    let text = route.to_string();
    assert!(text.contains("n_two") && !text.contains("n_one"), "{text}");
}

/// I6: through the service, a draft that adds a node its destination already has and removes it
/// again is not cancelled into nothing: the review still reports the refused addition.
#[tokio::test]
async fn an_addition_the_destination_holds_is_not_cancelled_through_the_service() {
    let world = World::new();
    let ann = user("u_ann");
    world.vendor_journey().await;
    let helper = agent("ag_helper", "u_ann");
    let again = json!({ "op": "add_node", "node": { "key": "n_workload", "id": "again",
        "kind": "action", "title": "Again" } });
    let drop = json!({ "op": "remove_node", "removal": { "node": "n_workload" } });
    let created = proposing("p_dup", &[again, drop]);
    world.ok(&helper, "apply_patch", created).await;
    let held = world
        .ok(
            &ann,
            "get_proposal",
            json!({ "proposal": "pr_workload", "review": true, "mutations": true }),
        )
        .await;
    let mutations = held["mutations"]["items"].as_array().unwrap();
    assert_eq!(mutations.len(), 2, "{mutations:#?}");
    let codes: Vec<&str> = held["review"]["violations"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|violation| violation["code"].as_str())
        .collect();
    assert!(codes.contains(&"duplicate_key"), "{codes:?}");
}

/// A proposal is discarded against its editing revision; a stale edit is refused.
#[tokio::test]
async fn a_proposal_is_discarded_against_its_revision() {
    let world = World::new();
    let ann = user("u_ann");
    world.vendor_journey().await;
    let [ingest, _] = breakdown();
    world
        .ok(&ann, "apply_patch", proposing("p_propose", &[ingest]))
        .await;
    let stale = json!({ "proposal": "pr_workload", "change": "discard", "base_revision": 7, "patch_id": "p_stale" });
    let stale = world.call(&ann, "edit_proposal", stale).await;
    assert!(
        matches!(stale, Err(cairn_mcp::ToolError::Rejected { .. })),
        "{stale:?}"
    );
    let discard = json!({ "proposal": "pr_workload", "change": "discard", "base_revision": 1, "patch_id": "p_discard" });
    let discarded = world.ok(&ann, "edit_proposal", discard).await;
    assert_eq!(discarded["state"], "discarded");
}

/// A breakdown of the workload placeholder into two sub-deliverables (B10).
fn breakdown() -> [Value; 2] {
    let child = |slug: &str| {
        json!({ "op": "add_node", "node": {
            "key": format!("n_workload_{slug}"), "id": slug, "parent": "n_workload",
            "kind": "deliverable", "title": format!("The {slug} workload"),
        }})
    };
    [child("ingest"), child("query")]
}

/// B8, I6: a save the service cannot make is answered by its kind, as every host answers it:
/// a save of a journey that does not exist is not found.
#[tokio::test]
async fn a_save_that_cannot_be_made_is_answered_by_its_kind() {
    let world = World::new();
    let ann = user("u_ann");
    world.vendor_journey().await;
    let save = json!({ "target": { "route": "saved" }, "base_revision": 0, "patch_id": "p_save",
        "proposal": "pr_save", "mutations": [
            { "op": "create_route", "name": "Saved" },
            { "op": "open_draft", "source": { "save_as_route": { "journey": "j_missing" } } },
        ] });
    let answered = world.call(&ann, "apply_patch", save).await;
    assert!(
        matches!(answered, Err(cairn_mcp::ToolError::NotFound { .. })),
        "{answered:?}"
    );
}

/// I6: what makes a write to a proposal malformed is refused at the argument at fault, and
/// nothing is drafted or applied: a revision without a proposal, a new proposal with no title,
/// an existing one named without its revision, a deployment revision, a save beside other
/// content, and anything added to a save.
#[tokio::test]
async fn a_write_to_a_proposal_is_refused_at_the_argument_at_fault() {
    let world = World::new();
    let ann = user("u_ann");
    world.vendor_journey().await;
    let [ingest, _] = breakdown();
    let with = |change: &dyn Fn(&mut Value)| {
        let mut arguments = proposing("p_one", std::slice::from_ref(&ingest));
        change(&mut arguments);
        arguments
    };
    let cases = [
        (
            with(&|arguments| {
                arguments.as_object_mut().unwrap().remove("proposal");
                arguments["proposal_revision"] = json!(1);
            }),
            "proposal_revision",
        ),
        (
            with(&|arguments| {
                arguments.as_object_mut().unwrap().remove("note");
            }),
            "note",
        ),
        (
            with(&|arguments| arguments["proposal_revision"] = json!(1)),
            "proposal_revision",
        ),
        (
            with(&|arguments| arguments["deployment_revision"] = json!(1)),
            "deployment_revision",
        ),
        (
            with(&|arguments| {
                arguments["target"] = json!({ "route": "saved" });
                arguments["mutations"] = json!([
                    { "op": "create_route", "name": "Saved" },
                    { "op": "open_draft", "source": { "save_as_route": { "journey": "j_vendor_eval" } } },
                    ingest.clone(),
                ]);
            }),
            "mutations",
        ),
    ];
    for (arguments, at) in cases {
        let answered = world.call(&ann, "apply_patch", arguments.clone()).await;
        let Err(cairn_mcp::ToolError::Arguments { path, .. }) = &answered else {
            panic!("{arguments}: {answered:?}");
        };
        assert_eq!(path, at, "{arguments}");
    }
    let listed = json!({ "scope": "destination", "destination": { "journey": "j_vendor_eval" } });
    let listed = world.ok(&ann, "list_proposals", listed).await;
    assert_eq!(listed["count"], 0, "nothing was drafted");
}

/// I6: an addition to a proposal drafted against another revision of its destination, or to
/// one that is closed, is rejected.
#[tokio::test]
async fn a_stale_or_closed_proposal_takes_no_addition() {
    let world = World::new();
    let ann = user("u_ann");
    world.vendor_journey().await;
    let [ingest, query] = breakdown();
    world
        .ok(&ann, "apply_patch", proposing("p_made", &[ingest]))
        .await;
    let mut stale = proposing("p_stale", std::slice::from_ref(&query));
    stale["proposal_revision"] = json!(1);
    stale["base_revision"] = json!(0);
    let answered = world.call(&ann, "apply_patch", stale).await;
    assert!(
        matches!(answered, Err(cairn_mcp::ToolError::Rejected { .. })),
        "{answered:?}"
    );
    let discard = json!({ "proposal": "pr_workload", "change": "discard", "base_revision": 1, "patch_id": "p_discard" });
    world.ok(&ann, "edit_proposal", discard).await;
    let mut closed = proposing("p_closed", &[query]);
    closed["proposal_revision"] = json!(2);
    let answered = world.call(&ann, "apply_patch", closed).await;
    assert!(
        matches!(answered, Err(cairn_mcp::ToolError::Rejected { .. })),
        "{answered:?}"
    );
}

/// A route-creating proposal of a chain of `steps` actions, each requiring the one before: a
/// proposal holds its net draft, so each edge is folded into the node it belongs to, and the
/// draft is `2 + steps` mutations, in order.
fn chain(steps: usize) -> Vec<Value> {
    let mut mutations = vec![
        json!({ "op": "create_route", "name": "Chain" }),
        json!({ "op": "open_draft", "source": "edit" }),
    ];
    for step in 0..steps {
        mutations.push(json!({ "op": "add_node", "node": {
            "key": format!("n_step_{step}"), "id": format!("step-{step}"),
            "kind": "action", "title": format!("Step {step}"),
        }}));
        if step > 0 {
            mutations.push(json!({ "op": "add_edge", "edge": {
                "node": format!("n_step_{step}"), "requires": format!("n_step_{}", step - 1),
            }}));
        }
    }
    mutations
}

/// I6, C14: checking a proposal costs what its answer says, not what its draft weighs. A
/// route-creating proposal of 300 mutations is reviewed in a small answer with its outline and
/// no mutations; they come back only when asked for, a page at a time, none dropped or repeated at
/// the page boundary.
#[tokio::test]
async fn a_proposal_read_leaves_the_draft_out_until_asked() {
    let world = World::new();
    let ann = user("u_ann");
    let mutations = chain(298);
    let create = json!({ "target": { "route": "chain" }, "base_revision": 0, "patch_id": "p_chain",
        "proposal": "pr_chain", "note": "A long chain", "mutations": mutations });
    world.ok(&ann, "apply_patch", create).await;
    let drafted_count = 300;
    let page_max = usize::try_from(PAGE_ITEM_COUNT_MAX).unwrap();

    let review = json!({ "proposal": "pr_chain", "review": true });
    let reviewed = world.ok(&ann, "get_proposal", review).await;
    assert_eq!(reviewed["review"].get("violations"), None, "{reviewed}");
    assert_eq!(
        reviewed.get("mutations"),
        None,
        "a review leaves the draft out"
    );
    assert_eq!(reviewed["proposal"]["outline"]["nodes_added"], 298);
    assert_eq!(reviewed["proposal"].get("draft"), None);
    let bytes = serde_json::to_vec(&reviewed).unwrap().len();
    assert!(bytes < 2048, "the review of 300 mutations is {bytes} bytes");

    let all = json!({ "proposal": "pr_chain", "mutations": true });
    let first = world.ok(&ann, "get_proposal", all).await;
    let page = &first["mutations"];
    assert_eq!(page["total"], drafted_count);
    assert_eq!(page["items"].as_array().unwrap().len(), page_max);
    let next = page["next"].clone();
    let second = json!({ "proposal": "pr_chain", "mutations": true, "cursor": next });
    let second = world.ok(&ann, "get_proposal", second).await;
    let rest = &second["mutations"];
    assert_eq!(
        rest["items"].as_array().unwrap().len(),
        drafted_count - page_max
    );
    assert_eq!(rest.get("next"), None, "the second page is the last");
    let mut read = page["items"].as_array().unwrap().clone();
    read.extend(rest["items"].as_array().unwrap().iter().cloned());
    let stored = world.service.proposal(&"pr_chain".parse().unwrap()).await;
    let stored = serde_json::to_value(stored.unwrap().unwrap().draft.mutations).unwrap();
    assert_eq!(
        Value::Array(read),
        stored,
        "the pages are the stored draft, each mutation once, in order"
    );
}

/// B8, I6: a proposal Cairn drafts for a save as a route shows its review items without its
/// mutations.
#[tokio::test]
async fn a_saved_routes_items_are_read_without_its_mutations() {
    let world = World::new();
    let ann = user("u_ann");
    world.vendor_journey().await;
    let save = json!({ "target": { "route": "saved" }, "base_revision": 0, "patch_id": "p_save",
        "proposal": "pr_save", "note": "Save it", "mutations": [
            { "op": "create_route", "name": "Saved" },
            { "op": "open_draft", "source": { "save_as_route": { "journey": "j_vendor_eval" } } },
        ] });
    world.ok(&ann, "apply_patch", save).await;
    let held = world
        .ok(&ann, "get_proposal", json!({ "proposal": "pr_save" }))
        .await;
    assert_eq!(held.get("mutations"), None);
    let items = held["items"]["items"]
        .as_array()
        .expect("its items are listed");
    assert_ne!(items.len(), 0, "{held}");
    assert_eq!(held["items"]["total"], items.len());
    assert_eq!(held["items"].get("next"), None, "a few items fit one page");
    let unreviewed = held["proposal"]["outline"]["nodes_added"].as_u64().unwrap();

    // A node the reviewer leaves out is not among the nodes the reviewed outline says it adds.
    let mut items = items.clone();
    let leaf = items
        .iter_mut()
        .find(|item| item["item"] == "exclusion")
        .expect("a save offers nodes to leave out");
    leaf["excluded"] = json!(true);
    let mutations = world
        .ok(
            &ann,
            "get_proposal",
            json!({ "proposal": "pr_save", "mutations": true }),
        )
        .await["mutations"]["items"]
        .clone();
    let draft = json!({ "title": "Save it", "destination_revision": 0,
        "mutations": mutations, "items": items });
    let replace = json!({ "proposal": "pr_save", "change": { "replace": { "draft": draft } },
        "base_revision": 1, "patch_id": "p_exclude" });
    world.ok(&ann, "edit_proposal", replace).await;
    let reviewed = json!({ "proposal": "pr_save", "review": true });
    let reviewed = world.ok(&ann, "get_proposal", reviewed).await;
    let kept = reviewed["proposal"]["outline"]["nodes_added"]
        .as_u64()
        .unwrap();
    assert!(
        kept < unreviewed,
        "{kept} nodes kept of {unreviewed} drafted"
    );
}

/// A route-creating proposal of `steps` independent actions, with one exclusion item for each.
async fn wide(world: &World, steps: usize) -> (Vec<Value>, Vec<Value>) {
    let mut mutations = vec![
        json!({ "op": "create_route", "name": "Wide" }),
        json!({ "op": "open_draft", "source": "edit" }),
    ];
    mutations.extend((0..steps).map(|step| {
        json!({ "op": "add_node", "node": {
            "key": format!("n_step_{step}"), "id": format!("step-{step}"),
            "kind": "action", "title": format!("Step {step}") }})
    }));
    let create = json!({ "target": { "route": "wide" }, "base_revision": 0, "patch_id": "p_wide",
        "proposal": "pr_wide", "note": "Wide", "mutations": mutations });
    world.ok(&user("u_ann"), "apply_patch", create).await;
    let items = (0..steps)
        .map(|step| json!({ "item": "exclusion", "node": format!("n_step_{step}"), "excluded": false }))
        .collect();
    (mutations, items)
}

/// I6: review items are paged like the drafted mutations, so a save of a large journey does not
/// put them all in every read.
#[tokio::test]
async fn review_items_come_a_page_at_a_time() {
    let world = World::new();
    let ann = user("u_ann");
    let page_max = usize::try_from(PAGE_ITEM_COUNT_MAX).unwrap();
    let steps = page_max + 50;
    let (mutations, items) = wide(&world, steps).await;
    let draft = json!({ "title": "Wide", "destination_revision": 0,
        "mutations": mutations, "items": items });
    let replace = json!({ "proposal": "pr_wide", "change": { "replace": { "draft": draft } },
        "base_revision": 1, "patch_id": "p_wide_items" });
    world.ok(&ann, "edit_proposal", replace).await;

    let first = world
        .ok(&ann, "get_proposal", json!({ "proposal": "pr_wide" }))
        .await;
    assert_eq!(first["items"]["total"], steps);
    assert_eq!(first["items"]["items"].as_array().unwrap().len(), page_max);
    let more = json!({ "proposal": "pr_wide", "items_cursor": first["items"]["next"] });
    let rest = world.ok(&ann, "get_proposal", more).await;
    assert_eq!(
        rest["items"]["items"].as_array().unwrap().len(),
        steps - page_max
    );
    assert_eq!(rest["items"].get("next"), None);
}

/// A write drafting a message into the vendor evaluation's route draft: `message` on the
/// access request's node, as proposal `pr_message`, at the route's revision `base`.
fn drafting_message(base: u64, message: &str) -> Value {
    json!({ "target": { "route": "vendor-evaluation" }, "base_revision": base,
        "patch_id": "p_message", "note": "Draft the access request", "proposal": "pr_message",
        "mutations": [
            { "op": "open_draft", "source": "edit" },
            { "op": "add_resource", "node": "n_access", "resource": {
                "key": "a_access_ask", "message_draft": message } },
        ] })
}

// PRD: A10, I4.
/// A write names roles by key, as `get_route` lists them: a placeholder naming a role by its
/// id is refused with the form a write takes and where keys are read, and the
/// same placeholder by key is saved.
#[tokio::test]
async fn a_placeholder_naming_a_role_by_id_is_refused_with_the_form_a_write_takes() {
    let world = World::new();
    let ann = user("u_ann");
    world.vendor_journey().await;
    let routes = world
        .ok(&ann, "get_route", json!({ "route": "vendor-evaluation" }))
        .await;
    let base = routes["revision"].as_u64().expect("a route revision");

    let by_id = world
        .call(
            &ann,
            "apply_patch",
            drafting_message(base, "Hi {{roles.reviewer.name}}"),
        )
        .await;
    let Err(cairn_mcp::ToolError::Arguments { path, message }) = &by_id else {
        panic!("{by_id:?}");
    };
    assert_eq!(path, "mutations[1].resource.message_draft");
    assert!(
        message.starts_with("message draft: role \"reviewer\""),
        "{message}"
    );
    assert!(
        message.contains("r_") && message.contains("get_route"),
        "{message}"
    );
    assert!(
        !message.contains("id and path"),
        "a write is not told the file form: {message}"
    );

    let by_key = drafting_message(base, "Hi {{roles.r_findings_reviewer.name}}");
    let saved = world.ok(&ann, "apply_patch", by_key).await;
    assert_eq!(saved["status"], "saved");
}
