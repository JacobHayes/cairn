//! The assembled server in process, on loopback through the binary's own listener: the
//! `Host` allowlist in front of everything, the capabilities the configuration offers, the
//! metrics, and the socket-level SSE write stall. The integration step runs these
//! (`mod in_process`).
#![cfg(test)]

mod in_process {
    use std::borrow::Cow;
    use std::sync::Arc;

    use cairn::root;
    use cairn_store::InProcessNotifier;
    use serde_json::json;

    use crate::support::{self, PUBLIC_HOST, get, send};

    /// A request for every surface: the API, its health check, MCP, auth's own routes, the
    /// UI, and metrics.
    const SURFACES: [(&str, &str); 6] = [
        ("GET", "/api/capabilities"),
        ("GET", "/healthz"),
        ("POST", "/api/mcp"),
        ("POST", "/api/auth/sign-out"),
        ("GET", "/"),
        ("GET", "/api/metrics"),
    ];

    const INITIALIZE: &str = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}"#;

    async fn request(
        address: std::net::SocketAddr,
        host: &str,
        surface: (&str, &str),
        token: Option<&str>,
    ) -> u16 {
        let bearer = token.map(|token| format!("Bearer {token}"));
        let mut headers = vec![
            ("content-type", "application/json"),
            ("accept", "application/json, text/event-stream"),
        ];
        if let Some(bearer) = &bearer {
            headers.push(("authorization", bearer.as_str()));
        }
        let (method, path) = surface;
        let body = (path == "/api/mcp").then_some(INITIALIZE);
        send(address, method, host, path, &headers, body)
            .await
            .status
    }

    /// The MCP server reports the version the host was assembled with (I2), not the crate's:
    /// a release's version reaches `serverInfo` through the root and the API's router.
    #[tokio::test]
    async fn mcp_reports_the_version_the_server_was_built_with() {
        let config = support::config(&support::dev_provider(Some("dev-token")));
        let assembly = root::Assembly {
            version: "1.2.3-test",
            ..support::assembly(Arc::new(InProcessNotifier::new()))
        };
        let address = support::serve(root::app(&config, assembly).unwrap()).await;
        let headers = [
            ("content-type", "application/json"),
            ("accept", "application/json, text/event-stream"),
            ("authorization", "Bearer dev-token"),
        ];
        let reply = send(
            address,
            "POST",
            PUBLIC_HOST,
            "/api/mcp",
            &headers,
            Some(INITIALIZE),
        )
        .await;
        assert_eq!(reply.status, 200, "{}", reply.text());
        assert_eq!(
            reply.json()["result"]["serverInfo"]["version"],
            json!("1.2.3-test")
        );
    }

    /// DNS-rebinding protection
    /// (decisions/2026-10-06-dns-rebinding-protection-is-a-host-allowlist-in-front.md):
    /// a request naming another host is refused on every surface before the auth layer,
    /// with or without a credential; the public host and, on this loopback listener, a
    /// loopback name are served.
    #[tokio::test]
    async fn only_the_configured_hosts_are_served_on_every_surface() {
        let config = support::config(&support::dev_provider(Some("dev-token")));
        let app = root::app(
            &config,
            support::assembly(Arc::new(InProcessNotifier::new())),
        )
        .unwrap();
        let address = support::serve(app).await;
        let loopback = format!("127.0.0.1:{}", address.port());
        for surface in SURFACES {
            for token in [None, Some("dev-token")] {
                for refused in [
                    "attacker.example",
                    "attacker.example:443",
                    "cairn.example.com.attacker.example",
                ] {
                    let status = request(address, refused, surface, token).await;
                    assert_eq!(status, 421, "{surface:?} for {refused} with {token:?}");
                }
            }
            for served in [PUBLIC_HOST, loopback.as_str()] {
                let status = request(address, served, surface, Some("dev-token")).await;
                assert!(
                    (200..300).contains(&status),
                    "{surface:?} for {served}: {status}"
                );
            }
        }
        // Past the allowlist, the auth layer still asks for the credential, except of the
        // health check.
        let anonymous = request(address, PUBLIC_HOST, ("GET", "/api/capabilities"), None).await;
        assert_eq!(anonymous, 401);
        let health = request(address, PUBLIC_HOST, ("GET", "/healthz"), None).await;
        assert_eq!(health, 200);
    }

    /// A server whose build holds a bundle with brotli and gzip companions, and the bundle's
    /// text.
    async fn serve_compressed_bundle() -> (std::net::SocketAddr, String) {
        use std::io::Write as _;
        let text = "export const answer = 42;\n".repeat(200);
        let mut brotli = Vec::new();
        brotli::CompressorWriter::new(&mut brotli, 4096, 5, 22)
            .write_all(text.as_bytes())
            .unwrap();
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        gzip.write_all(text.as_bytes()).unwrap();
        let mut assembly = support::assembly(Arc::new(InProcessNotifier::new()));
        for (path, bytes) in [
            ("assets/big-1a2b.js", text.clone().into_bytes()),
            ("assets/big-1a2b.js.br", brotli),
            ("assets/big-1a2b.js.gz", gzip.finish().unwrap()),
        ] {
            assembly.assets.push(cairn::assets::Asset {
                path: path.to_owned(),
                bytes: Cow::Owned(bytes),
                media_type: "text/javascript".to_owned(),
            });
        }
        let config = support::config(&support::dev_provider(None));
        let address = support::serve(root::app(&config, assembly).unwrap()).await;
        (address, text)
    }

    fn header(reply: &support::Reply, name: &str) -> Option<String> {
        reply.head.lines().skip(1).find_map(|line| {
            let (found, value) = line.split_once(':')?;
            found
                .eq_ignore_ascii_case(name)
                .then(|| value.trim().to_owned())
        })
    }

    /// A request accepting brotli gets the brotli form with its encoding named and a `Vary`
    /// on the request header; gzip is the next choice, and a request accepting neither (or
    /// refusing brotli) gets the file as it is. The companions are not files of their own.
    #[tokio::test]
    async fn an_asset_is_answered_in_the_best_form_the_request_accepts() {
        use std::io::Read as _;
        let (address, text) = serve_compressed_bundle().await;
        let path = "/assets/big-1a2b.js";
        let ask = |accept: &'static str| async move {
            let headers = [("accept-encoding", accept)];
            send(address, "GET", PUBLIC_HOST, path, &headers, None).await
        };

        let brotli = ask("gzip, br").await;
        assert_eq!(header(&brotli, "content-encoding").as_deref(), Some("br"));
        assert_eq!(header(&brotli, "vary").as_deref(), Some("accept-encoding"));
        assert_eq!(
            header(&brotli, "cache-control").as_deref(),
            Some("public, max-age=31536000, immutable")
        );
        assert_eq!(
            header(&brotli, "content-type").as_deref(),
            Some("text/javascript")
        );
        let mut decoded = String::new();
        brotli::Decompressor::new(brotli.body.as_slice(), 4096)
            .read_to_string(&mut decoded)
            .unwrap();
        assert_eq!(decoded, text);
        assert!(brotli.body.len() < text.len());

        let gzip = ask("gzip;q=0.5, deflate").await;
        assert_eq!(header(&gzip, "content-encoding").as_deref(), Some("gzip"));
        let mut decoded = String::new();
        flate2::read::GzDecoder::new(gzip.body.as_slice())
            .read_to_string(&mut decoded)
            .unwrap();
        assert_eq!(decoded, text);

        for accept in [
            "identity",
            "br;q=0, gzip;q=0",
            "BR;Q=0, GZIP;Q=0",
            "deflate",
        ] {
            let plain = ask(accept).await;
            assert_eq!(header(&plain, "content-encoding"), None, "{accept}");
            assert_eq!(header(&plain, "vary").as_deref(), Some("accept-encoding"));
            assert_eq!(plain.text(), text, "{accept}");
        }
        let unasked = send(address, "GET", PUBLIC_HOST, path, &[], None).await;
        assert_eq!(header(&unasked, "content-encoding"), None);
        assert_eq!(unasked.text(), text);

        let companion = get(address, PUBLIC_HOST, "/assets/big-1a2b.js.br").await;
        assert_eq!(companion.status, 404);
    }

    /// The page is compressed too, though it is stamped when the server starts.
    #[tokio::test]
    async fn the_page_is_answered_in_the_form_the_request_accepts() {
        use std::io::Read as _;
        let (address, _) = serve_compressed_bundle().await;
        let plain = get(address, PUBLIC_HOST, "/").await;
        let headers = [("accept-encoding", "br")];
        let compressed = send(address, "GET", PUBLIC_HOST, "/screen/path", &headers, None).await;
        assert_eq!(
            header(&compressed, "content-encoding").as_deref(),
            Some("br")
        );
        let mut decoded = String::new();
        brotli::Decompressor::new(compressed.body.as_slice(), 4096)
            .read_to_string(&mut decoded)
            .unwrap();
        assert_eq!(decoded, plain.text());
    }

    /// What a request reached.
    #[derive(Debug, PartialEq, Eq)]
    enum Reached {
        /// The app's page.
        Page,
        /// An endpoint's JSON answer, with this status.
        Endpoint(u16),
        /// The API's answer that nothing is served there.
        NoEndpoint,
        /// Nothing: not found, and not the page.
        Missing,
    }

    /// The route map: the
    /// server keeps `/api/`, `/.well-known/`, and `/healthz`, and answers every other path
    /// with the app's page, so a screen's address loads; a path the server keeps that no
    /// endpoint serves is no endpoint, never the page.
    #[tokio::test]
    async fn the_server_keeps_its_prefixes_and_every_other_path_is_the_apps_page() {
        let config = support::config(&support::dev_provider(Some("dev-token")));
        let app = root::app(
            &config,
            support::assembly(Arc::new(InProcessNotifier::new())),
        )
        .unwrap();
        let address = support::serve(app).await;
        let page = &support::assets()[0].bytes;
        let headers = [("authorization", "Bearer dev-token")];
        let cases = [
            ("GET", "/", Reached::Page),
            ("GET", "/journeys/j_vendor_eval", Reached::Page),
            ("GET", "/journeys?status=any", Reached::Page),
            ("GET", "/journeys/new?route=r", Reached::Page),
            ("GET", "/journeys/j_a/nodes/n_plan?view=list", Reached::Page),
            ("GET", "/journeys/j_a/edges/n_a~n_plan", Reached::Page),
            ("GET", "/routes/new", Reached::Page),
            ("HEAD", "/routes/vendor-evaluation/versions", Reached::Page),
            ("GET", "/capabilities", Reached::Page),
            ("GET", "/healthz", Reached::Endpoint(200)),
            ("GET", "/api/capabilities", Reached::Endpoint(200)),
            ("GET", "/api", Reached::NoEndpoint),
            ("GET", "/api/", Reached::NoEndpoint),
            ("GET", "/api/no-such-endpoint", Reached::NoEndpoint),
            (
                "GET",
                "/api/journeys/j_vendor_eval/no-such-view",
                Reached::NoEndpoint,
            ),
            ("POST", "/api/no-such-endpoint", Reached::NoEndpoint),
            ("GET", "/.well-known/no-such-document", Reached::NoEndpoint),
            ("POST", "/journeys/j_vendor_eval/patches", Reached::Missing),
            ("GET", "/assets/index-gone.js", Reached::Missing),
        ];
        for (method, path, expected) in cases {
            let reply = send(address, method, PUBLIC_HOST, path, &headers, None).await;
            let html = reply
                .head
                .to_ascii_lowercase()
                .contains("content-type: text/html");
            // The page as served carries the build's meta tag (assets::router); the rest is the file.
            let served = reply.text();
            let unstamped = match (
                served.find("<meta name=\"cairn-build\""),
                served.find("</head>"),
            ) {
                (Some(start), Some(end)) => format!("{}{}", &served[..start], &served[end..]),
                _ => served.clone(),
            };
            let reached = match reply.status {
                200 if html && (method == "HEAD" || unstamped.as_bytes() == page.as_ref()) => {
                    Reached::Page
                }
                404 if reply.body.is_empty() => Reached::Missing,
                404 if reply.json()["error"] == json!("no_such_endpoint") => Reached::NoEndpoint,
                status => Reached::Endpoint(status),
            };
            assert_eq!(reached, expected, "{method} {path}: {}", reply.text());
        }
    }

    /// On the demo, a browser with no credential is let in as the development user, so the
    /// app never shows it the sign-in screen (which only a 401 or 403 brings); with
    /// `--sign-in` it is answered 401.
    #[tokio::test]
    async fn only_a_demo_without_the_development_user_asks_a_browser_to_sign_in() {
        let cases = [
            (cairn::demo::Visitors::DevUser, 200),
            (cairn::demo::Visitors::SignIn, 401),
        ];
        for (visitors, expected) in cases {
            let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let listen = free.local_addr().unwrap();
            drop(free);
            let config = cairn::demo::config(listen, visitors).unwrap();
            let assembly = support::assembly(Arc::new(InProcessNotifier::new()));
            let address = support::serve(root::app(&config, assembly).unwrap()).await;
            let host = listen.to_string();
            let me = support::send(address, "GET", &host, "/api/users/me", &[], None).await;
            assert_eq!(me.status, expected, "{visitors:?}: {}", me.text());
        }
    }

    /// I2: on the demo, with no cookie, a token a person made and presented as the only
    /// credential signs in as its agent for that person: the built-in OAuth server is asked
    /// before the dev provider that would otherwise name every request, the person alone.
    #[tokio::test]
    async fn a_demo_agent_token_acts_as_its_agent() {
        let free = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let listen = free.local_addr().unwrap();
        drop(free);
        let config = cairn::demo::config(listen, cairn::demo::Visitors::DevUser).unwrap();
        let app = root::app(
            &config,
            support::assembly(Arc::new(InProcessNotifier::new())),
        )
        .unwrap();
        let address = support::serve(app).await;
        let host = listen.to_string();
        let made = support::send(
            address,
            "POST",
            &host,
            "/api/users/me/tokens",
            &[("content-type", "application/json")],
            Some(r#"{"name":"nightly"}"#),
        )
        .await;
        assert_eq!(made.status, 201, "{}", made.text());
        let minted = made.json();
        let bearer = format!("Bearer {}", minted["token"].as_str().unwrap());
        let by_agent = support::send(
            address,
            "GET",
            &host,
            "/api/users/me",
            &[("authorization", &bearer)],
            None,
        )
        .await;
        let by_person = support::send(address, "GET", &host, "/api/users/me", &[], None).await;
        assert_eq!(by_agent.status, 200, "{}", by_agent.text());
        assert_eq!(by_agent.json()["agent"], minted["agent"]);
        assert_eq!(by_agent.json()["user"], by_person.json()["user"]);
        assert_eq!(by_person.json()["agent"], json!(null));
    }

    /// Behind an authenticating proxy on another machine (Tailscale proxy mode listing the
    /// proxy's address): through the real listener, the proxy's headers sign its user in
    /// at the public host, the same headers from a peer the list does not name (this
    /// machine) are refused, the proxy's anonymous health check is answered, and a request
    /// naming the listener's address rather than the public host is refused before any of
    /// it. The peer is always 127.0.0.1, the one loopback address every kernel answers, so
    /// one server lists it as the proxy and another lists a different machine.
    #[tokio::test]
    async fn behind_a_listed_proxy_only_its_login_headers_sign_in() {
        async fn serve_listing(proxy: &str) -> std::net::SocketAddr {
            let tailscale = format!(
                "[[auth]]\nkind = \"tailscale\"\nname = \"tailnet\"\ntrusted_proxies = [\"{proxy}\"]\n"
            );
            let mut config = support::config(&tailscale);
            // A listener on every address, as one on a private network is: only the listed
            // proxy's headers are trusted on it, not this machine's.
            config.listen = "0.0.0.0:0".parse().unwrap();
            let app = root::app(
                &config,
                support::assembly(Arc::new(InProcessNotifier::new())),
            )
            .unwrap();
            support::serve(app).await
        }
        let headers = [
            ("tailscale-user-login", "ann@example.org"),
            ("tailscale-user-name", "Ann"),
        ];

        let proxied = serve_listing("127.0.0.1").await;
        let me = support::send(proxied, "GET", PUBLIC_HOST, "/api/users/me", &headers, None).await;
        assert_eq!(me.status, 200, "{}", me.text());
        let login = &me.json()["logins"][0];
        assert_eq!(login["provider"], json!("tailnet"));
        assert_eq!(login["subject"], json!("ann@example.org"));
        let anonymous =
            support::send(proxied, "GET", PUBLIC_HOST, "/api/users/me", &[], None).await;
        assert_eq!(anonymous.status, 401);
        let health = support::send(proxied, "GET", PUBLIC_HOST, "/healthz", &[], None).await;
        assert_eq!(health.status, 200);
        let listener_address = format!("127.0.0.1:{}", proxied.port());
        let misdirected =
            support::send(proxied, "GET", &listener_address, "/healthz", &[], None).await;
        assert_eq!(misdirected.status, 421);

        let elsewhere = serve_listing("127.0.0.2").await;
        let refused = support::send(
            elsewhere,
            "GET",
            PUBLIC_HOST,
            "/api/users/me",
            &headers,
            None,
        )
        .await;
        assert_eq!(refused.status, 403, "{}", refused.text());
    }

    /// I5: the assistant is in the capabilities exactly when it is configured; MCP
    /// always is, with the configured sign-in methods in order.
    #[tokio::test]
    async fn the_capabilities_follow_the_configuration() {
        let assistant = "[assistant]\nendpoint = \"http://127.0.0.1:9/v1\"\nmodel = \"m\"\n";
        for (extra, offered) in [("", false), (assistant, true)] {
            let config = support::config(&format!("{}{extra}", support::dev_provider(None)));
            let app = root::app(
                &config,
                support::assembly(Arc::new(InProcessNotifier::new())),
            )
            .unwrap();
            let address = support::serve(app).await;
            let capabilities = get(address, PUBLIC_HOST, "/api/capabilities").await.json();
            assert_eq!(capabilities["assistant"], json!(offered));
            assert_eq!(
                capabilities["mcp"],
                json!({ "url": format!("https://{PUBLIC_HOST}/api/mcp"), "sign_in": ["dev_user"], "tokens": false })
            );
            assert_eq!(
                capabilities["auth"],
                json!([{ "name": "dev", "kind": "dev" }])
            );
        }
    }

    /// The UI is served from the web build: the page at `/` and at its own path, each file
    /// with its media type, bundles cached for good and the page revalidated.
    #[tokio::test]
    async fn the_web_build_is_served_beside_the_api() {
        let config = support::config(&support::dev_provider(None));
        let app = root::app(
            &config,
            support::assembly(Arc::new(InProcessNotifier::new())),
        )
        .unwrap();
        let address = support::serve(app).await;
        for path in ["/", "/index.html"] {
            let page = get(address, PUBLIC_HOST, path).await;
            assert_eq!(page.status, 200);
            assert!(
                page.head.contains("content-type: text/html"),
                "{}",
                page.head
            );
            assert!(
                page.head.contains("cache-control: no-cache"),
                "{}",
                page.head
            );
        }
        let bundle = get(address, PUBLIC_HOST, "/assets/index-test.js").await;
        assert_eq!(bundle.text(), "export {};");
        assert!(bundle.head.contains("immutable"), "{}", bundle.head);
        assert_eq!(
            get(address, PUBLIC_HOST, "/assets/other.js").await.status,
            404
        );
    }

    /// The page, at each of its addresses, is stamped with the web build's digest, and every
    /// response, the API's and the UI's, carries it (ARCHITECTURE, Web UI: version skew); a
    /// bundle changed by one byte changes it.
    #[tokio::test]
    async fn the_page_and_every_response_carry_the_build_digest() {
        let build = cairn::assets::digest(&support::assets());
        assert_eq!(build.len(), 64);
        let mut changed = support::assets();
        changed[1].bytes = Cow::Borrowed(b"export {}!");
        assert_ne!(cairn::assets::digest(&changed), build);
        let config = support::config(&support::dev_provider(None));
        let app = root::app(
            &config,
            support::assembly(Arc::new(InProcessNotifier::new())),
        )
        .unwrap();
        let address = support::serve(app).await;
        for path in ["/", "/index.html", "/journeys/j_one"] {
            let page = get(address, PUBLIC_HOST, path).await.text();
            let meta = format!("<meta name=\"cairn-build\" content=\"{build}\" /></head>");
            assert!(page.contains(&meta), "{path}: {page}");
        }
        for path in ["/", "/api/capabilities", "/api/journeys/j_absent/document"] {
            let reply = get(address, PUBLIC_HOST, path).await;
            let stamp = format!("cairn-build: {build}");
            assert!(reply.head.contains(&stamp), "{path}: {}", reply.head);
        }
    }

    /// A page with no `</head>` to stamp the build in does not start.
    #[test]
    fn a_server_whose_page_has_no_head_does_not_start() {
        let config = support::config(&support::dev_provider(None));
        let mut assembly = support::assembly(Arc::new(InProcessNotifier::new()));
        assembly.assets[0].bytes = Cow::Borrowed(b"<!doctype html><title>Cairn</title>");
        assert!(matches!(
            root::app(&config, assembly),
            Err(root::StartupError::WebBuild(_))
        ));
    }

    /// A binary without a web build does not start.
    #[test]
    fn a_server_without_a_web_build_does_not_start() {
        let config = support::config(&support::dev_provider(None));
        let mut assembly = support::assembly(Arc::new(InProcessNotifier::new()));
        assembly
            .assets
            .retain(|asset| asset.path != cairn::assets::INDEX);
        assert!(matches!(
            root::app(&config, assembly),
            Err(root::StartupError::WebBuild(_))
        ));
    }

    /// A provider that refuses this listener stops startup, naming it: the dev provider on
    /// an address other machines reach, without its override.
    #[test]
    fn a_provider_refusing_its_listener_stops_startup() {
        let mut config = support::config(&support::dev_provider(None));
        config.listen = "0.0.0.0:0".parse().unwrap();
        let refused = root::app(
            &config,
            support::assembly(Arc::new(InProcessNotifier::new())),
        );
        let Err(root::StartupError::Providers(problems)) = refused else {
            panic!("the dev provider started off loopback");
        };
        assert_eq!(
            problems
                .iter()
                .map(|problem| problem.key.as_str())
                .collect::<Vec<_>>(),
            ["auth.dev"]
        );
    }

    /// Observability: the request counts and latencies the API records, the derive and
    /// commit durations, all at `/api/metrics`, behind the auth layer.
    #[tokio::test]
    async fn metrics_show_requests_derives_and_commits() {
        static RECORDER: std::sync::OnceLock<metrics_exporter_prometheus::PrometheusHandle> =
            std::sync::OnceLock::new();
        let handle = RECORDER
            .get_or_init(|| {
                metrics_exporter_prometheus::PrometheusBuilder::new()
                    .install_recorder()
                    .unwrap()
            })
            .clone();
        let database = std::path::Path::new(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("metrics-{}.db", std::process::id()));
        let _ = std::fs::remove_file(&database);
        crate::support::seed::seed_fixtures(&database)
            .await
            .unwrap();
        let store = Arc::new(cairn_store_sqlite::SqliteStore::open(&database).unwrap());
        let config = support::config(&support::dev_provider(Some("dev-token")));
        let assembly = root::Assembly {
            store,
            notifier: Arc::new(InProcessNotifier::new()),
            assets: support::assets(),
            metrics: handle,
            clock: cairn_auth::Clock::system(),
            version: "dev",
        };
        let address = support::serve(root::app(&config, assembly).unwrap()).await;
        let bearer = [("authorization", "Bearer dev-token")];
        let derived = send(
            address,
            "GET",
            PUBLIC_HOST,
            "/api/journeys/j_hiring/derived",
            &bearer,
            None,
        )
        .await;
        assert_eq!(derived.status, 200, "{}", derived.text());
        assert_eq!(get(address, PUBLIC_HOST, "/api/metrics").await.status, 401);
        let metrics = send(address, "GET", PUBLIC_HOST, "/api/metrics", &bearer, None)
            .await
            .text();
        for name in [
            cairn_api::observe::REQUESTS,
            cairn_api::observe::REQUEST_DURATION,
            cairn_service::DERIVE_DURATION,
            cairn_store_sqlite::COMMIT_DURATION,
        ] {
            assert!(metrics.contains(name), "{name} missing from:\n{metrics}");
        }
    }

    /// decisions/2026-10-06-where-the-sse-write-stall-is-enforced.md: an SSE client that
    /// stops reading, with the stream still ticking, loses its subscriber slot within the
    /// connection's user timeout plus one coalescing interval of its receive window closing.
    /// The kernel closes the connection at `TCP_USER_TIMEOUT`, long before the server's send
    /// buffer could fill and stall the API's own channel. The kernel starts that clock at its
    /// first zero-window probe, one retransmission timeout (at least Linux's 200 ms minimum)
    /// after the window closes, which the bound allows for. The listener is given a one-second
    /// user timeout rather than the write stall the binary sets (`listener::tests` checks that
    /// one), so the test waits a second, not the stall
    /// (decisions/2026-10-06-where-the-sse-write-stall-is-enforced.md); the
    /// API's own stall cannot free the slot that soon, so the socket option is what freed it.
    #[cfg(any(target_os = "linux", target_os = "android"))]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_subscriber_that_stops_reading_loses_its_slot_at_the_user_timeout() {
        use std::io::{Read, Write};
        use std::time::{Duration, Instant};

        use cairn::limits::{SSE_COALESCING_INTERVAL, SSE_WRITE_STALL};
        use cairn_schema::{Domain, Revision, RevisionOf};
        use cairn_store::Notifier;

        /// The revision stream of every journey.
        const JOURNEY_TICKS: &str = "/api/events/stream?domain=journeys";

        let user_timeout = Duration::from_secs(1);
        let notifier = Arc::new(InProcessNotifier::new());
        let config = support::config(&support::dev_provider(None));
        let app = root::app(&config, support::assembly(Arc::clone(&notifier))).unwrap();
        let address = support::serve_with_user_timeout(app, user_timeout).await;

        // A subscriber with the smallest receive buffer the kernel allows, so its window
        // closes within a moment of ticks once it stops reading.
        let socket =
            socket2::Socket::new(socket2::Domain::IPV4, socket2::Type::STREAM, None).unwrap();
        socket.set_recv_buffer_size(1).unwrap();
        socket.connect(&address.into()).unwrap();
        let mut client: std::net::TcpStream = socket.into();
        let request = format!("GET {JOURNEY_TICKS} HTTP/1.1\r\nhost: {PUBLIC_HOST}\r\n\r\n");
        client.write_all(request.as_bytes()).unwrap();
        let mut head = [0_u8; 64];
        let read = client.read(&mut head).unwrap();
        assert!(
            head[..read].starts_with(b"HTTP/1.1 200"),
            "{}",
            String::from_utf8_lossy(&head[..read])
        );
        assert_eq!(notifier.subscriber_count(), 1);

        // It reads no more. The stream keeps ticking: a hundred journeys move four times a
        // coalescing interval.
        let ticking = Arc::clone(&notifier);
        let ticker = tokio::spawn(async move {
            let mut revision = Revision::NONE;
            loop {
                revision = revision.next();
                for number in 0..100 {
                    let journey = format!("j_tick_{number}").parse().unwrap();
                    ticking.publish(&RevisionOf::Domain(Domain::Journey(journey)), revision);
                }
                tokio::time::sleep(SSE_COALESCING_INTERVAL / 4).await;
            }
        });

        // Its receive window has closed once the bytes waiting in it stop growing.
        client.set_nonblocking(true).unwrap();
        let mut waiting = 0;
        let mut window_closed = Instant::now();
        let mut buffer = vec![0_u8; 1 << 20];
        let started = Instant::now();
        while notifier.subscriber_count() > 0 {
            assert!(
                started.elapsed() < SSE_WRITE_STALL,
                "the slot was not freed at the socket"
            );
            let now_waiting = client.peek(&mut buffer).unwrap_or(waiting);
            if now_waiting > waiting {
                waiting = now_waiting;
                window_closed = Instant::now();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let freed = window_closed.elapsed();
        ticker.abort();
        eprintln!(
            "freed {freed:?} after the window closed, {:?} after reading stopped",
            started.elapsed()
        );
        assert!(
            freed >= user_timeout,
            "freed after {freed:?}, before the user timeout"
        );
        // Linux's minimum retransmission timeout (TCP_RTO_MIN): the delay before the first
        // zero-window probe, from which the user timeout counts.
        let first_probe = Duration::from_millis(200);
        assert!(
            freed <= user_timeout + SSE_COALESCING_INTERVAL + first_probe,
            "freed after {freed:?}, past the user timeout and one interval"
        );
    }

    /// PRACTICES, Explicit limits: requests in flight are bounded per process, so the UI and
    /// `/api/metrics` share the API's limit. With the API full of requests whose bodies have not
    /// arrived, every surface answers 503 until they go.
    #[tokio::test]
    async fn every_surface_shares_the_in_flight_limit() {
        use std::time::{Duration, Instant};

        use cairn_api::limits::REQUEST_IN_FLIGHT_COUNT_MAX;
        use tokio::io::AsyncWriteExt;

        let config = support::config(&support::dev_provider(None));
        let app = root::app(
            &config,
            support::assembly(Arc::new(InProcessNotifier::new())),
        )
        .unwrap();
        let address = support::serve(app).await;
        let mut held = Vec::new();
        for _ in 0..REQUEST_IN_FLIGHT_COUNT_MAX {
            let mut stream = tokio::net::TcpStream::connect(address).await.unwrap();
            let request = format!(
                "POST /api/deployment/patches HTTP/1.1\r\nhost: {PUBLIC_HOST}\r\ncontent-type: application/json\r\ncontent-length: 64\r\n\r\n{{"
            );
            stream.write_all(request.as_bytes()).await.unwrap();
            held.push(stream);
        }
        let started = Instant::now();
        while get(address, PUBLIC_HOST, "/api/capabilities").await.status != 503 {
            assert!(
                started.elapsed() < Duration::from_secs(3),
                "the API never filled"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        for path in ["/api/metrics", "/", "/assets/index-test.js"] {
            assert_eq!(get(address, PUBLIC_HOST, path).await.status, 503, "{path}");
        }
        drop(held);
        let started = Instant::now();
        while get(address, PUBLIC_HOST, "/api/metrics").await.status != 200 {
            assert!(
                started.elapsed() < Duration::from_secs(3),
                "the slots were never freed"
            );
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Stopping the server ends its open event streams, cleanly and at once, so the stop
    /// completes when the requests in flight have, not after the drain limit with the
    /// streams dropped.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn stopping_the_server_ends_open_event_streams_and_completes_promptly() {
        use std::time::Duration;

        use cairn::limits::SHUTDOWN_DRAIN_MAX;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let notifier = Arc::new(InProcessNotifier::new());
        let config = support::config(&support::dev_provider(None));
        let app = root::app(&config, support::assembly(notifier)).unwrap();
        let bound = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = bound.local_addr().unwrap();
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let serving = tokio::spawn(cairn::listener::serve(bound, app, async move {
            let _ = stopped.await;
        }));

        let mut client = tokio::net::TcpStream::connect(address).await.unwrap();
        let request = format!(
            "GET /api/events/stream?domain=journeys HTTP/1.1\r\nhost: {PUBLIC_HOST}\r\n\r\n"
        );
        client.write_all(request.as_bytes()).await.unwrap();
        let mut head = [0_u8; 64];
        let read = client.read(&mut head).await.unwrap();
        assert!(head[..read].starts_with(b"HTTP/1.1 200"));

        stop.send(()).unwrap();
        let served = tokio::time::timeout(SHUTDOWN_DRAIN_MAX / 4, serving).await;
        served
            .expect("the stop waited on the open event stream")
            .unwrap()
            .unwrap();
        // The client sees the stream end, not a reset: the body's last chunk, then EOF.
        let mut rest = Vec::new();
        tokio::time::timeout(Duration::from_secs(5), client.read_to_end(&mut rest))
            .await
            .unwrap()
            .unwrap();
        assert!(rest.ends_with(b"0\r\n\r\n"), "{rest:?}");
    }
}
