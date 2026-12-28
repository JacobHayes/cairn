//! The OIDC provider against a stub issuer on loopback (H1: OAuth/OIDC against a
//! registered provider): a sign-in ends in a session for the login the ID token names,
//! and every way an ID token or a callback can be wrong is refused, sending the browser
//! back with the problem the sign-ins answer then reports.

#[cfg(test)]
mod oidc {
    use std::sync::Arc;

    use axum::Router;
    use axum::body::Body;
    use axum::http::header::{COOKIE, LOCATION};
    use axum::http::{HeaderMap, HeaderValue, StatusCode};
    use cairn_auth::{Auth, AuthProvider, OidcConfig, OidcProvider};
    use cairn_schema::{Actor, Login, SignInProblem};
    use cairn_store::{AuthLogQuery, AuthStore};

    use crate::auth::support::issuer::{Advertise, Issuer, Person, Spoil};
    use crate::auth::support::{
        LOCAL, World, app, base, cookie_header, cookies_set, request, send, whoami, with_cookie,
    };

    const ANN: Person = Person {
        subject: "248289761001",
        name: "Ann Example",
        email: "Ann@Example.org",
        email_verified: true,
    };

    struct Setup {
        world: World,
        issuer: Issuer,
        auth: Auth,
        router: Router,
    }

    /// Where the browser came back to, and the problem the sign-ins answer reports for it.
    type Refused = (String, Option<SignInProblem>);

    const RETURN_TO: &str = "/journeys?mine=1";

    async fn setup() -> Setup {
        let world = World::new();
        let issuer = Issuer::start(world.clock.clock()).await;
        let config = OidcConfig {
            name: "oidc".parse().unwrap(),
            issuer: issuer.url(),
            client_id: "cairn".to_owned(),
            client_secret: None,
        };
        let provider = OidcProvider::new(config, world.accounts.clone(), &base()).unwrap();
        let providers: Vec<Arc<dyn AuthProvider>> = vec![Arc::new(provider)];
        let auth = world.auth(providers);
        let router = app(&auth);
        Setup {
            world,
            issuer,
            auth,
            router,
        }
    }

    /// What a browser holds after starting a sign-in: the issuer's authorization URL and
    /// the cookies Cairn set.
    struct Started {
        location: String,
        cookies: String,
    }

    /// Starts the sign-in the sign-ins answer offers, from a browser holding `browser_cookies`.
    async fn start(setup: &Setup, browser_cookies: &str) -> Started {
        let offered = setup.auth.sign_ins(&HeaderMap::new()).sign_ins;
        let uri = format!("{}?return_to=/journeys%3Fmine%3D1", offered[0].path);
        let request = with_cookie(request(&uri, LOCAL), browser_cookies);
        let response = send(&setup.router, request.body(Body::empty()).unwrap()).await;
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let location = response.headers()[LOCATION].to_str().unwrap().to_owned();
        Started {
            location,
            cookies: held_after(browser_cookies, &response),
        }
    }

    /// The cookies a browser holding `held` holds after `response`.
    fn held_after(held: &str, response: &axum::http::Response<Body>) -> String {
        let set = cookies_set(response);
        let kept = held
            .split("; ")
            .filter_map(|pair| pair.split_once('='))
            .filter(|(name, _)| !set.iter().any(|(set_name, _)| set_name == name))
            .map(|(name, value)| (name.to_owned(), value.to_owned()));
        let all: Vec<(String, String)> = kept.chain(set.iter().cloned()).collect();
        cookie_header(&all)
    }

    /// The problem the sign-ins answer reports to a browser holding `cookies`.
    fn problem(setup: &Setup, cookies: &str) -> Option<SignInProblem> {
        let mut headers = HeaderMap::new();
        if !cookies.is_empty() {
            headers.insert(COOKIE, HeaderValue::from_str(cookies).unwrap());
        }
        setup.auth.sign_ins(&headers).problem
    }

    /// A callback that refused the sign-in: where it sent the browser, and the problem the
    /// sign-ins answer then reports. It starts no session.
    fn refused(setup: &Setup, held: &str, response: &axum::http::Response<Body>) -> Refused {
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        let set: Vec<String> = cookies_set(response)
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        assert_eq!(
            set,
            ["cairn_sign_in_problem"],
            "a refused sign-in starts no session"
        );
        let location = response.headers()[LOCATION].to_str().unwrap().to_owned();
        (location, problem(setup, &held_after(held, response)))
    }

    fn state_of(location: &str) -> String {
        let url: url::Url = location.parse().unwrap();
        let mut pairs = url.query_pairs();
        pairs
            .find(|(name, _)| name == "state")
            .unwrap()
            .1
            .into_owned()
    }

    /// The issuer's callback, from a browser holding `cookies`.
    async fn callback(
        setup: &Setup,
        code: &str,
        state: &str,
        cookies: &str,
    ) -> axum::http::Response<Body> {
        let uri = format!("/api/auth/oidc/callback?code={code}&state={state}");
        let request = with_cookie(request(&uri, LOCAL), cookies);
        send(&setup.router, request.body(Body::empty()).unwrap()).await
    }

    /// A whole sign-in by `person`, from a browser holding `cookies`: the session cookie it
    /// ends with, or how it was refused.
    async fn sign_in(
        setup: &Setup,
        person: &Person,
        spoil: Spoil,
        cookies: &str,
    ) -> Result<String, Refused> {
        let started = start(setup, cookies).await;
        let code = setup.issuer.approve(&started.location, person, spoil);
        let state = state_of(&started.location);
        let response = callback(setup, &code, &state, &started.cookies).await;
        let set = cookies_set(&response);
        let Some(session) = set.iter().find(|(name, _)| name == "cairn_session") else {
            return Err(refused(setup, &started.cookies, &response));
        };
        assert_eq!(response.status(), StatusCode::SEE_OTHER);
        assert_eq!(response.headers()[LOCATION], RETURN_TO);
        assert_eq!(
            problem(setup, &held_after(&started.cookies, &response)),
            None
        );
        Ok(format!("cairn_session={}", session.1))
    }

    async fn actor(setup: &Setup, session: &str) -> Actor {
        let request = with_cookie(request("/whoami", LOCAL), session);
        whoami(&setup.router, request.body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    /// H1: a sign-in through the issuer ends in a session for a user holding the login
    /// the ID token names, with its verified email (H3).
    #[tokio::test]
    async fn a_sign_in_ends_in_a_session_for_the_login_the_issuer_names() {
        let setup = setup().await;
        let session = sign_in(&setup, &ANN, Spoil::Nothing, "").await.unwrap();
        let signed_in = actor(&setup, &session).await;
        let held = setup.world.store.logins_of(&signed_in.user).await.unwrap();
        let login = Login {
            provider: "oidc".parse().unwrap(),
            subject: ANN.subject.parse().unwrap(),
            name: Some(ANN.name.parse().unwrap()),
            verified_emails: [ANN.email.parse().unwrap()].into(),
        };
        assert_eq!(held.len(), 1);
        assert_eq!(
            (&held[0].provider, &held[0].subject),
            (&login.provider, &login.subject)
        );
        assert_eq!(held[0].verified_emails, login.verified_emails);
        assert_eq!(held[0].name, login.name);
        let again = sign_in(&setup, &ANN, Spoil::Nothing, "").await.unwrap();
        assert_eq!(actor(&setup, &again).await, signed_in);
    }

    /// An ID token with the wrong issuer or audience, expired, badly signed, or for another
    /// sign-in's nonce is refused, and no session is started.
    #[tokio::test]
    async fn a_spoiled_id_token_is_refused() {
        let setup = setup().await;
        let spoils = [
            Spoil::Audience,
            Spoil::Expired,
            Spoil::Signature,
            Spoil::Nonce,
        ];
        for spoil in spoils {
            let refused = sign_in(&setup, &ANN, spoil, "").await;
            let failed = (RETURN_TO.to_owned(), Some(SignInProblem::Failed));
            assert_eq!(refused, Err(failed), "{spoil:?}");
        }
        assert_eq!(setup.world.log().await, Vec::new());
    }

    /// `state` and the PKCE verifier are bound to the browser that started the sign-in: a
    /// callback without its cookie, with another sign-in's, or replayed is refused, and sent
    /// to the start, since where it began is not this browser's to say.
    #[tokio::test]
    async fn the_state_and_verifier_are_bound_to_the_browser_that_started() {
        let setup = setup().await;
        let theirs = start(&setup, "").await;
        let elsewhere = ("/".to_owned(), Some(SignInProblem::OtherBrowser));
        let expired = ("/".to_owned(), Some(SignInProblem::Expired));
        for cookies in ["", theirs.cookies.as_str()] {
            let other = start(&setup, "").await;
            let code = setup.issuer.approve(&other.location, &ANN, Spoil::Nothing);
            let response = callback(&setup, &code, &state_of(&other.location), cookies).await;
            assert_eq!(
                refused(&setup, cookies, &response),
                elsewhere,
                "{cookies:?}"
            );
            // Taken either way: the browser that started it cannot finish it now.
            let late = callback(&setup, &code, &state_of(&other.location), &other.cookies).await;
            assert_eq!(refused(&setup, &other.cookies, &late), expired);
        }
        let fresh = start(&setup, "").await;
        let code = setup.issuer.approve(&fresh.location, &ANN, Spoil::Nothing);
        let state = state_of(&fresh.location);
        let first = callback(&setup, &code, &state, &fresh.cookies).await;
        assert_eq!(first.headers()[LOCATION], RETURN_TO);
        let replay = callback(&setup, &code, &state, &fresh.cookies).await;
        assert_eq!(refused(&setup, &fresh.cookies, &replay), expired);
    }

    /// H3: an email the issuer does not mark verified signs no one in: a sign-in with no
    /// verified email is refused, starting no session and creating no user, and the browser
    /// goes back where it was, told why, until it starts again.
    #[tokio::test]
    async fn an_unverified_email_signs_no_one_in() {
        let setup = setup().await;
        let unverified = Person {
            subject: "unverified",
            email_verified: false,
            ..ANN
        };
        let started = start(&setup, "").await;
        let code = setup
            .issuer
            .approve(&started.location, &unverified, Spoil::Nothing);
        let state = state_of(&started.location);
        let response = callback(&setup, &code, &state, &started.cookies).await;
        let told = (RETURN_TO.to_owned(), Some(SignInProblem::UnverifiedEmail));
        assert_eq!(refused(&setup, &started.cookies, &response), told);
        let query = AuthLogQuery::default();
        let logged = setup.world.accounts.auth_log(&query).await.unwrap();
        assert_eq!(logged.items, Vec::new(), "no user or login was added");
        let held = held_after(&started.cookies, &response);
        let again = start(&setup, &held).await;
        assert_eq!(problem(&setup, &again.cookies), None);
    }

    /// An issuer that answers with an error and no code (the person cancelled, or the
    /// issuer refused them) signs no one in, and the browser goes back where it was.
    #[tokio::test]
    async fn a_sign_in_the_issuer_declined_goes_back_where_it_began() {
        let setup = setup().await;
        let started = start(&setup, "").await;
        let state = state_of(&started.location);
        let uri = format!("/api/auth/oidc/callback?error=access_denied&state={state}");
        let request = with_cookie(request(&uri, LOCAL), &started.cookies);
        let response = send(&setup.router, request.body(Body::empty()).unwrap()).await;
        let declined = (RETURN_TO.to_owned(), Some(SignInProblem::Declined));
        assert_eq!(refused(&setup, &started.cookies, &response), declined);
    }

    /// The issuer's endpoints are called over https or to this machine only, whatever its
    /// discovery document advertises: a token endpoint over plain http elsewhere fails the
    /// sign-in.
    #[tokio::test]
    async fn the_issuer_is_called_only_over_https_or_loopback() {
        let setup = setup().await;
        setup.issuer.advertise(Advertise::PlainHttpToken);
        let refused = sign_in(&setup, &ANN, Spoil::Nothing, "").await;
        let failed = (RETURN_TO.to_owned(), Some(SignInProblem::Failed));
        assert_eq!(refused, Err(failed));
    }
}
