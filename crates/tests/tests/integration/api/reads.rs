//! The reads, the caller, and agent tokens over HTTP, in process against the memory store
//! (PRACTICES, Testing): each answers what the service or auth holds (C16, C17, I2,
//! E6, H2, H3, J5), the domain document derives as the server would, and each malformed
//! read is answered with its problem.
#![cfg(test)]

mod in_process {
    use axum::http::{Method, StatusCode};
    use cairn_api::client::{Reply, Transport};
    use cairn_api::error::status_of;
    use cairn_api::wire::{AgentToken, MintedToken};
    use cairn_engine::{Graph, derive};
    use cairn_schema::{Deployment, DomainDocument, Journey, Route, RouteVersion};
    use cairn_service::wire::{
        Caller, Capabilities, EventPage, JourneyPage, Problem, ProblemCode, RouteDetail, RoutePage,
        SearchHit, SearchPage, Tour, TourStanding, UserName,
    };

    use crate::api::support::{self, World, get, post};

    const JOURNEY: &str = "/api/journeys/j_vendor_eval";

    /// H3: the deployment's users are the identities a login verified an email for: Chen has an
    /// email nobody signed in with, so is not one. The caller's own identity, made on
    /// arrival, is.
    #[tokio::test]
    async fn the_users_are_the_identities_a_login_verified() {
        use crate::people::keys::BEN;
        let world = World::start().await;
        let ann = world.vendor_after(0).await;
        crate::fixtures::sign_in(&*world.store, "u_ben", "ben@example.org").await;
        let caller: Caller = get(&ann, "/api/users/me").await;
        let users: cairn_service::wire::DeploymentUsers = get(&ann, "/api/deployment/users").await;
        let mut expected: std::collections::BTreeSet<String> =
            caller.identities.iter().map(ToString::to_string).collect();
        expected.insert(BEN.to_owned());
        let listed: Vec<String> = users.identities.iter().map(ToString::to_string).collect();
        assert_eq!(listed, expected.into_iter().collect::<Vec<_>>());
    }

    /// I2: the route index lists every route in id order, a page at a time, each with its
    /// latest version and whether a draft is open.
    #[tokio::test]
    async fn the_route_index_pages_in_id_order() {
        let world = World::start().await;
        let ann = world.vendor_after(0).await;
        let second = support::publish_fixture_route("hiring-loop");
        let reply = post(
            &ann,
            "/api/routes/hiring-loop/patches",
            &support::request(&second),
        )
        .await;
        support::ok::<serde_json::Value>(&reply);

        let first: RoutePage = get(&ann, "/api/routes?size=1").await;
        let after = first.next.clone().unwrap();
        let rest: RoutePage = get(&ann, &format!("/api/routes?after={after}")).await;
        assert_eq!(rest.next, None);
        let listed: Vec<(String, Option<u32>, bool)> = first
            .items
            .iter()
            .chain(&rest.items)
            .map(|route| {
                let latest = route.latest_version.map(cairn_schema::VersionNumber::get);
                (route.header.id.to_string(), latest, route.draft_open)
            })
            .collect();
        let published = |id: &str| (id.to_owned(), Some(1), false);
        assert_eq!(
            listed,
            [published("hiring-loop"), published("vendor-evaluation")]
        );
    }

    /// B13: a route is inserted through the service, and the journey's inserted root keeps
    /// the pointer to the version it came from.
    #[tokio::test]
    async fn an_inserted_route_leaves_a_pointer_on_its_root() {
        let world = World::start().await;
        let ann = world.vendor_after(1).await;
        let seed = support::publish_fixture_route("security-review");
        support::ok::<serde_json::Value>(
            &post(
                &ann,
                "/api/routes/security-review/patches",
                &support::request(&seed),
            )
            .await,
        );
        let insert = "- op: insert_route\n  insertion: i_review\n  route: {route: security-review, version: 1}\n";
        let patch = support::patch("p_insert", "{journey: j_vendor_eval}", 1, insert);
        let reply = post(
            &ann,
            "/api/journeys/j_vendor_eval/patches",
            &support::request(&patch),
        )
        .await;
        support::ok::<serde_json::Value>(&reply);

        let journey: Journey = get(&ann, JOURNEY).await;
        let pointed: Vec<_> = journey
            .graph
            .nodes
            .values()
            .filter_map(|node| node.from_route.as_ref())
            .collect();
        assert_eq!(pointed.len(), 1);
        assert_eq!(pointed[0].route.as_str(), "security-review");
    }

    /// E6: the references read names the journeys that refer to an identity, as the service
    /// reads them, and an identity the deployment lacks is not found.
    #[tokio::test]
    async fn the_references_read_names_the_journeys_that_refer_to_an_identity() {
        let world = World::start().await;
        let ann = world.vendor_after(2).await;
        let eli = "who_e7h2jv3nxc4yaw6t";
        let references: cairn_service::wire::IdentityReferences = get(
            &ann,
            &format!("/api/deployment/identities/{eli}/references"),
        )
        .await;
        let held = world
            .service
            .identity_references(&eli.parse().unwrap())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(references.journeys.len(), held.journeys.len());
        let named: Vec<_> = references
            .journeys
            .iter()
            .map(|journey| journey.id.as_str())
            .collect();
        assert_eq!(named, ["j_vendor_eval"]);
        let unknown = ann
            .send(
                Method::GET,
                "/api/deployment/identities/who_nobody/references",
                None,
            )
            .await
            .unwrap();
        assert_eq!(unknown.status, StatusCode::NOT_FOUND);
    }

    /// Every read answers what the service holds (C16, C17, E6, H3, J5), and capabilities
    /// what the host offers.
    #[tokio::test]
    async fn every_read_answers_what_the_service_holds() {
        let world = World::start().await;
        let ann = world.vendor_after(2).await;
        let service = &world.service;
        let id = "j_vendor_eval".parse().unwrap();
        let route_id = "vendor-evaluation".parse().unwrap();

        let journey: Journey = get(&ann, JOURNEY).await;
        assert_eq!(Some(journey), service.journey(&id).await.unwrap());
        let route: Route = get(&ann, "/api/routes/vendor-evaluation").await;
        assert_eq!(Some(route), service.route(&route_id).await.unwrap());
        let version: RouteVersion = get(&ann, "/api/routes/vendor-evaluation/versions/1").await;
        assert_eq!(version.version.get(), 1);
        let detail: RouteDetail = get(&ann, "/api/routes/vendor-evaluation/versions").await;
        assert_eq!(detail.versions[0].journeys, [id.clone()].into());
        let deployment: Deployment = get(&ann, "/api/deployment").await;
        assert_eq!(deployment, service.deployment().await.unwrap());
        let index: JourneyPage = get(&ann, "/api/journeys?status=active&size=1").await;
        assert_eq!((index.items.len(), index.next), (1, None));
        let none: JourneyPage = get(&ann, "/api/journeys?status=archived").await;
        assert_eq!(none.items.len(), 0);
        let found: SearchPage = get(&ann, "/api/search?text=ANALYTICS").await;
        assert!(found.items[0].hits.contains(&SearchHit::JourneyName));
        let events: EventPage = get(
            &ann,
            "/api/events?log=journey:j_vendor_eval&type=answer_set&size=2",
        )
        .await;
        assert_eq!(events.items.len(), 2);
        assert!(events.next.is_some(), "five answers, two per page");
        let rest: EventPage = get(
            &ann,
            &format!(
                "/api/events?log=journey:j_vendor_eval&type=answer_set&after={}",
                events.next.unwrap()
            ),
        )
        .await;
        assert_eq!(rest.items.len(), 3);

        let caller: Caller = get(&ann, "/api/users/me").await;
        assert_eq!(
            caller.identities,
            ["who_k3d7qm2xw5tn6pfa".parse().unwrap()].into()
        );
        assert_eq!(caller.agent, None);
        let emails: Vec<_> = caller
            .logins
            .iter()
            .flat_map(|login| &login.verified_emails)
            .collect();
        assert!(
            !caller.logins.is_empty() && !emails.is_empty(),
            "the login that names the identity is listed with its verified email"
        );
        let capabilities: Capabilities = get(&ann, "/api/capabilities").await;
        assert_eq!(capabilities, service.capabilities().clone());
        assert!(!capabilities.assistant);
    }

    /// PRACTICES, Explicit limits: arrival is part of the request, so a create that stalls
    /// is answered as timed out at the request limit, not held past it; and once the store
    /// answers again the same user's next request arrives.
    #[tokio::test(start_paused = true)]
    async fn an_arrival_that_stalls_runs_into_the_request_timeout() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicU32, Ordering};
        use std::time::Duration;

        let world = World::start().await;
        let bob = world.signed_in("bob");
        // The create's commit waits far past the limit; the count shows it got that far.
        let reached = Arc::new(AtomicU32::new(0));
        let counted = Arc::clone(&reached);
        world.faults.pause_with(Arc::new(move |_| {
            counted.fetch_add(1, Ordering::SeqCst);
            Box::pin(tokio::time::sleep(Duration::from_secs(60)))
        }));
        let began = tokio::time::Instant::now();
        let reply = bob.send(Method::GET, "/api/users/me", None).await.unwrap();
        assert_eq!(reply.status, StatusCode::SERVICE_UNAVAILABLE);
        assert!(
            reached.load(Ordering::SeqCst) > 0,
            "arrival reached the commit"
        );
        let waited = began.elapsed();
        assert!(
            waited >= cairn_api::limits::REQUEST_DURATION_MAX
                && waited < cairn_api::limits::REQUEST_DURATION_MAX + Duration::from_secs(1),
            "answered at the limit, not before or after it: {waited:?}"
        );

        world.faults.clear_pause();
        let again: Caller = get(&bob, "/api/users/me").await;
        assert_eq!(again.identities.len(), 1, "the next request arrives");
    }

    /// H3: a user's first request gives them an identity holding their verified email, named
    /// by their login; later requests, over HTTP and MCP alike, find it rather than adding
    /// another.
    #[tokio::test]
    async fn a_first_request_gives_the_caller_an_identity_and_later_ones_reuse_it() {
        let world = World::start().await;
        let bob = world.signed_in("bob");
        let first: Caller = get(&bob, "/api/users/me").await;
        assert_eq!(first.identities.len(), 1);
        let deployment: Deployment = get(&bob, "/api/deployment").await;
        let identity = deployment.identities.values().next().unwrap();
        assert_eq!(
            identity.name.as_ref().map(cairn_schema::Title::as_str),
            Some("bob")
        );
        let emails: Vec<&str> = identity
            .emails
            .iter()
            .map(cairn_schema::Email::as_str)
            .collect();
        assert_eq!(emails, ["bob@example.org"]);

        let again: Caller = get(&bob, "/api/users/me").await;
        let _: Deployment = get(&bob, "/api/deployment").await;
        assert_eq!(again.identities, first.identities);
        let after: Deployment = get(&bob, "/api/deployment").await;
        assert_eq!(
            after.revision, deployment.revision,
            "nothing more was created"
        );
    }

    /// H3: a user goes by the identity their verified email names, else by the name their
    /// sign-in gave; a user that does not exist is left out, and a request for more users
    /// than a page holds is refused.
    #[tokio::test]
    async fn a_user_goes_by_their_identity_else_their_sign_in_name() {
        let world = World::start().await;
        let ann = world.vendor_after(3).await;
        let bob = world.signed_in("bob");
        let ann_user = get::<Caller>(&ann, "/api/users/me").await.user;
        let bob_user = get::<Caller>(&bob, "/api/users/me").await.user;

        let ask = format!("/api/users?id={ann_user}&id=u_nobody&id={bob_user}");
        let named: Vec<UserName> = get(&ann, &ask).await;
        let name_of = |user: &cairn_schema::UserId| {
            named
                .iter()
                .find(|each| &each.user == user)
                .map(|each| each.name.to_string())
        };
        let deployment: Deployment = get(&ann, "/api/deployment").await;
        let lead = deployment
            .identities
            .values()
            .find(|identity| identity.key.as_str() == "who_k3d7qm2xw5tn6pfa")
            .unwrap();
        assert_eq!(name_of(&ann_user), Some(lead.display().to_owned()));
        assert_eq!(name_of(&bob_user), Some("bob".to_owned()));
        assert_eq!(named.len(), 2, "u_nobody has no name to give");

        let many = (0..=cairn_schema::limits::PAGE_ITEM_COUNT_MAX)
            .map(|each| format!("id=u_user{each}"))
            .collect::<Vec<_>>()
            .join("&");
        let refused = ann
            .send(Method::GET, &format!("/api/users?{many}"), None)
            .await
            .unwrap();
        assert_eq!(refused.status, StatusCode::BAD_REQUEST);
    }

    /// The domain document carries the stored journey and the caller's derive inputs and
    /// nothing derived; deriving it gives what the server derives at the same inputs.
    #[tokio::test]
    async fn a_document_derives_to_what_the_server_derives() {
        let world = World::start().await;
        let ann = world.vendor_after(3).await;
        world.clock.set("2026-10-06T03:00:00Z");
        let sent: serde_json::Value = get(&ann, &format!("{JOURNEY}/document")).await;
        let document: DomainDocument = serde_json::from_value(sent.clone()).unwrap();
        let stored = world
            .service
            .journey(&"j_vendor_eval".parse().unwrap())
            .await
            .unwrap();
        assert_eq!(Some(&document.journey), stored.as_ref());
        assert_eq!(
            sent["journey"],
            serde_json::to_value(stored.unwrap()).unwrap()
        );
        assert_eq!(
            document.inputs.today.to_string(),
            "2026-10-05",
            "today in the deployment's zone"
        );
        assert_eq!(
            document.inputs.viewer,
            ["who_k3d7qm2xw5tn6pfa".parse().unwrap()].into()
        );

        let deployment = world.service.deployment().await.unwrap();
        let now = "2026-10-06T03:00:00Z".parse().unwrap();
        let inputs =
            support::settings().derive_inputs(now, document.inputs.viewer.clone(), deployment);
        assert_eq!(inputs, document.inputs);
        let journey = &document.journey;
        let graph = Graph::new(journey.graph.clone(), &inputs.deployment).unwrap();
        let on_server = derive(&graph, Some(journey.header.created_on), &inputs);
        let received =
            Graph::new(document.journey.graph.clone(), &document.inputs.deployment).unwrap();
        let in_browser = derive(
            &received,
            Some(document.journey.header.created_on),
            &document.inputs,
        );
        assert_eq!(in_browser, on_server);
    }

    /// H2: a user mints an agent token, which then signs requests in as an agent acting for
    /// them; a revoked token is refused.
    #[tokio::test]
    async fn an_agent_token_acts_for_its_user_until_revoked() {
        let world = World::start().await;
        let ann = world.signed_in("ann");
        let named = serde_json::json!({ "name": "nightly report" });
        let reply = post(&ann, "/api/users/me/tokens", &named).await;
        assert_eq!(reply.status, StatusCode::CREATED);
        let minted: MintedToken = reply.json().unwrap();
        let agent = world.bearer(&minted.token);
        let as_agent: Caller = get(&agent, "/api/users/me").await;
        let as_user: Caller = get(&ann, "/api/users/me").await;
        assert_eq!(
            (&as_agent.user, as_agent.agent.as_ref()),
            (&as_user.user, Some(&minted.agent))
        );

        let listed: Vec<AgentToken> = get(&ann, "/api/users/me/tokens").await;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].agent, minted.agent);

        let revoke = format!("/api/users/me/tokens/{}", minted.agent);
        let revoked = ann.send(Method::DELETE, &revoke, None).await.unwrap();
        assert_eq!(revoked.status, StatusCode::NO_CONTENT);
        let after = agent
            .send(Method::GET, "/api/users/me", None)
            .await
            .unwrap();
        assert_eq!(after.status, StatusCode::UNAUTHORIZED);
        let missing = ann
            .send(Method::DELETE, "/api/users/me/tokens/ag_nobody", None)
            .await
            .unwrap();
        assert_eq!(missing.status, StatusCode::NOT_FOUND);
    }

    /// H2: where no provider accepts agent tokens, minting one is refused and stores nothing.
    #[tokio::test]
    async fn an_agent_token_is_not_made_where_none_is_accepted() {
        let world = World::start_without_tokens().await;
        let ann = world.signed_in("ann");
        let named = serde_json::json!({ "name": "nightly report" });
        let reply = post(&ann, "/api/users/me/tokens", &named).await;
        assert_eq!(reply.status, StatusCode::FORBIDDEN);
        let listed: Vec<AgentToken> = get(&ann, "/api/users/me/tokens").await;
        assert_eq!(listed, [] as [cairn_api::wire::AgentToken; 0]);
    }

    /// The tour: a caller with no record reads none and today; a write replaces only the record
    /// it expects, a stale one answers 409 with the current record, another user's tour is
    /// their own, and a write that contradicts itself is malformed.
    #[tokio::test]
    async fn the_tour_is_written_only_over_the_record_expected() {
        async fn put(who: &Transport, body: serde_json::Value) -> Reply {
            who.send(Method::PUT, "/api/users/me/tour", Some(&body))
                .await
                .unwrap()
        }
        let world = World::start().await;
        let ann = world.signed_in("ann");
        let bob = world.signed_in("bob");
        let none = serde_json::json!({ "state": "none" });
        let before: Tour = get(&ann, "/api/users/me/tour").await;
        assert_eq!(before.state, TourStanding::None);
        assert_eq!(before.practice_journey, None);

        let start = |journey: &str, expect: serde_json::Value| serde_json::json!({ "state": "started", "practice_journey": journey, "expect": expect });
        let reply = put(&ann, start("j_first", none.clone())).await;
        assert_eq!(reply.status, StatusCode::NO_CONTENT);
        let started: Tour = get(&ann, "/api/users/me/tour").await;
        assert_eq!(started.state, TourStanding::Started);
        assert_eq!(
            started
                .practice_journey
                .as_ref()
                .map(ToString::to_string)
                .as_deref(),
            Some("j_first")
        );
        assert_eq!(started.today, before.today);

        // A second tab that still sees no record loses, and is told what is there.
        let late = put(&ann, start("j_second", none.clone())).await;
        assert_eq!(late.status, StatusCode::CONFLICT);
        assert_eq!(late.json::<Tour>().unwrap(), started);
        let other = serde_json::json!({ "state": "started", "practice_journey": "j_second" });
        let ending = |expect: serde_json::Value| serde_json::json!({ "state": "finished", "expect": expect });
        let stale = put(&ann, ending(other)).await;
        assert_eq!(stale.status, StatusCode::CONFLICT);

        let run = serde_json::json!({ "state": "started", "practice_journey": "j_first" });
        let finished = put(&ann, ending(run)).await;
        assert_eq!(finished.status, StatusCode::NO_CONTENT);
        let after: Tour = get(&ann, "/api/users/me/tour").await;
        assert_eq!(
            (after.state, after.practice_journey),
            (TourStanding::Finished, None)
        );
        let bobs: Tour = get(&bob, "/api/users/me/tour").await;
        assert_eq!(bobs.state, TourStanding::None);

        let contradictions = [
            serde_json::json!({ "state": "started", "expect": { "state": "none" } }),
            serde_json::json!({ "state": "dismissed", "practice_journey": "j_x", "expect": { "state": "none" } }),
            serde_json::json!({ "state": "dismissed", "expect": { "state": "started" } }),
        ];
        for body in contradictions {
            let reply = put(&bob, body.clone()).await;
            assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{body}");
        }
        let bobs: Tour = get(&bob, "/api/users/me/tour").await;
        assert_eq!(bobs.state, TourStanding::None);
    }

    /// Each malformed read is answered with its problem at its status.
    #[tokio::test]
    async fn a_malformed_read_is_answered_with_its_problem() {
        let world = World::start().await;
        let ann = world.vendor_after(1).await;
        let cases = [
            ("/api/journeys/not-a-journey-id", ProblemCode::BadRequest),
            ("/api/journeys/j_missing", ProblemCode::NotFound),
            ("/api/journeys/%FF", ProblemCode::BadRequest),
            (
                "/api/routes/vendor-evaluation/versions/two",
                ProblemCode::BadRequest,
            ),
            (
                "/api/routes/vendor-evaluation/versions/9",
                ProblemCode::NotFound,
            ),
            ("/api/journeys?colour=blue", ProblemCode::BadRequest),
            ("/api/journeys?route=r_a&route=r_b", ProblemCode::BadRequest),
            ("/api/events?log=node:n_a", ProblemCode::BadRequest),
            ("/api/search", ProblemCode::BadRequest),
        ];
        for (target, code) in cases {
            let reply = ann.send(Method::GET, target, None).await.unwrap();
            assert_eq!(reply.status, status_of(code), "{target}");
            assert_eq!(reply.json::<Problem>().unwrap().error, code, "{target}");
        }
        let wrong = ann.send(Method::DELETE, JOURNEY, None).await.unwrap();
        assert_eq!(wrong.status, StatusCode::METHOD_NOT_ALLOWED);
    }
}
