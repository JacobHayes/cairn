//! Route files and the drafting flows over HTTP, in process against the memory store
//! (PRACTICES, Testing): a version exported and imported back as a new draft (A13);
//! save as route drafted as a proposal (B8); and each request that cannot be drafted answers
//! its problem.
#![cfg(test)]

mod in_process {
    use axum::http::{Method, StatusCode};
    use cairn_api::client::Reply;
    use cairn_schema::{Domain, Proposal, ReviewItem, RouteFile, from_yaml};
    use cairn_service::wire::{Problem, ProblemCode, ProposalAnswer};
    use serde_json::json;

    use crate::api::support::{self, World, get, ok, post};

    const ROUTE: &str = "/api/routes/vendor-evaluation";

    fn route_v2() -> RouteFile {
        let path = support::fixtures_root().join("vendor-evaluation/route-v2.yaml");
        from_yaml(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn saved(answer: ProposalAnswer) -> Proposal {
        match answer {
            ProposalAnswer::Saved { proposal, .. } => proposal,
            other => panic!("saved: {other:?}"),
        }
    }

    fn problem(reply: &Reply) -> (StatusCode, ProblemCode) {
        let problem: Problem = reply.json().unwrap();
        (reply.status, problem.error)
    }

    /// A13: version 1 exported names the version it is, and an export without a version is the
    /// latest; imported back unchanged it is refused, and with a title changed it is a
    /// proposal, answered from its receipt when resubmitted, that publishes nothing.
    #[tokio::test]
    async fn an_export_imports_back_as_a_proposal() {
        let world = World::start().await;
        let ann = world.vendor_after(1).await;
        let exported: RouteFile = get(&ann, &format!("{ROUTE}/export?version=1")).await;
        assert_eq!(
            exported.extends.map(cairn_schema::VersionNumber::get),
            Some(1)
        );
        let latest: RouteFile = get(&ann, &format!("{ROUTE}/export")).await;
        assert_eq!(latest, exported, "the latest is version 1");

        let target = format!("{ROUTE}/import");
        let unchanged = post(
            &ann,
            &target,
            &json!({"patch_id": "p_same", "file": exported}),
        )
        .await;
        assert!(
            !unchanged.status.is_success(),
            "a file with no change is refused"
        );

        let mut changed = exported.clone();
        changed.nodes.as_mut_slice()[0].title = "A renamed first node".parse().unwrap();
        let import = json!({"patch_id": "p_import", "file": changed});
        let reply = post(&ann, &target, &import).await;
        let imported: ProposalAnswer = ok(&reply);
        assert!(
            matches!(imported, ProposalAnswer::Saved { .. }),
            "{imported:?}"
        );
        // The file holds nodes nothing links to the final milestone; the answer lists no finding for them.
        let raw: serde_json::Value = reply.json().unwrap();
        assert_eq!(raw.get("notices"), None, "{raw}");
        let again: ProposalAnswer = ok(&post(&ann, &target, &import).await);
        assert!(
            matches!(again, ProposalAnswer::AlreadySaved { .. }),
            "{again:?}"
        );
        let still: RouteFile = get(&ann, &format!("{ROUTE}/export")).await;
        assert_eq!(still, exported, "an import publishes nothing");
        // A proposal adding one more such node previews without a finding of its own.
        let held: serde_json::Value = get(&ann, ROUTE).await;
        let spare = json!({
            "patch": {
                "id": "p_spare",
                "target": {"route": "vendor-evaluation"},
                "base_revision": held["revision"],
                "mutations": [{"op": "add_node", "node": {"key": "n_spare", "id": "spare", "kind": "action", "title": "Spare"}}],
            },
            "note": "Add a spare node",
            "proposal": "pr_spare",
        });
        saved(ok(&post(&ann, &format!("{ROUTE}/patches"), &spare).await));
        let preview = post(
            &ann,
            &format!("{ROUTE}/proposals/pr_spare/preview"),
            &json!({}),
        )
        .await;
        let preview: serde_json::Value = preview.json().unwrap();
        assert_eq!(
            preview["preview"],
            json!({"outline": {"nodes_added": 1}}),
            "{preview}"
        );
    }

    /// A route has no draft to open, publish or discard: a patch naming one of those mutations
    /// is refused whole, and the route is as it was.
    #[tokio::test]
    async fn a_patch_naming_a_draft_mutation_is_refused() {
        let world = World::start().await;
        let ann = world.vendor_after(1).await;
        let before: RouteFile = get(&ann, &format!("{ROUTE}/export")).await;
        for (op, former) in [
            ("open_draft", json!({"op": "open_draft", "source": "edit"})),
            ("publish_draft", json!({"op": "publish_draft"})),
            ("discard_draft", json!({"op": "discard_draft"})),
        ] {
            let patch = json!({
                "patch": {
                    "id": format!("p_{op}"),
                    "target": {"route": "vendor-evaluation"},
                    "base_revision": 1,
                    "mutations": [former],
                }
            });
            let reply = post(&ann, &format!("{ROUTE}/patches"), &patch).await;
            assert!(
                reply.status.is_client_error(),
                "{op} is refused: {}",
                reply.status
            );
            let body = String::from_utf8_lossy(&reply.body);
            assert!(
                body.contains("unknown variant") && body.contains(op),
                "{op} is not a mutation: {body}"
            );
        }
        let after: RouteFile = get(&ann, &format!("{ROUTE}/export")).await;
        assert_eq!(after, before);
    }

    /// The patch that proposes saving the vendor evaluation as a draft of the new route
    /// `route`.
    fn saving(patch_id: &str, proposal: &str, route: &str, name: &str) -> serde_json::Value {
        json!({
            "patch": {
                "id": patch_id,
                "target": {"route": route},
                "base_revision": 0,
                "mutations": [
                    {"op": "create_route", "name": name},
                    {"op": "save_as_route", "journey": "j_vendor_eval"},
                ],
            },
            "proposal": proposal,
        })
    }

    /// B8, I6: save as route is drafted as a proposal for the route, with a review item per
    /// node to exclude.
    #[tokio::test]
    async fn save_as_route_is_drafted_as_a_proposal() {
        let world = World::start().await;
        let ann = world.vendor_after(3).await;
        let save = saving("p_save", "pr_save", "saved-evaluation", "Saved evaluation");
        let drafted = saved(ok(&post(
            &ann,
            "/api/routes/saved-evaluation/patches",
            &save,
        )
        .await));
        let route = Domain::Route("saved-evaluation".parse().unwrap());
        assert_eq!(drafted.destination, route);
        let exclusions = drafted.draft.items.as_slice().iter();
        let exclusions = exclusions.filter(|item| matches!(item, ReviewItem::Exclusion { .. }));
        assert_ne!(exclusions.count(), 0);
    }

    /// `/routes/new` is the app's new-route form, so no route can be called `new`: a route
    /// file naming it, a save as route to it, and the path to it are refused before anything is
    /// stored (A13, B8).
    #[tokio::test]
    async fn no_route_can_be_called_new() {
        let world = World::start().await;
        let ann = world.vendor_after(3).await;
        let mut file = serde_json::to_value(route_v2()).unwrap();
        file["route"] = json!("new");
        let import = json!({"patch_id": "p_import_new", "file": file});
        let save = saving("p_save_new", "pr_save_new", "new", "New");
        for (target, body) in [
            ("/api/routes/new/import".to_owned(), import.clone()),
            (format!("{ROUTE}/import"), import),
            ("/api/routes/new/patches".to_owned(), save),
        ] {
            let reply = post(&ann, &target, &body).await;
            assert!(reply.status.is_client_error(), "{target}: {}", reply.status);
        }
    }

    /// A version that does not exist is not found; a file of another route is refused.
    #[tokio::test]
    async fn each_request_that_cannot_be_drafted_answers_its_problem() {
        let world = World::start().await;
        let ann = world.vendor_after(1).await;
        let mut other = route_v2();
        other.route = "another-route".parse().unwrap();
        let import = json!({"patch_id": "p_import", "file": other});
        let cases = [(
            format!("{ROUTE}/import"),
            import,
            ProblemCode::TargetMismatch,
        )];
        for (target, body, code) in cases {
            let reply = post(&ann, &target, &body).await;
            let expected = (cairn_api::error::status_of(code), code);
            assert_eq!(problem(&reply), expected, "{target}: {body}");
        }
        let missing = ann
            .send(Method::GET, &format!("{ROUTE}/export?version=9"), None)
            .await;
        assert_eq!(
            problem(&missing.unwrap()),
            (StatusCode::NOT_FOUND, ProblemCode::NotFound)
        );
    }
}
