//! The OIDC provider (H1: OAuth/OIDC against a registered provider; ARCHITECTURE, Auth):
//! an authorization-code sign-in with PKCE against the configured issuer, ending in a
//! browser session. Discovery, the code exchange, and every ID token check (issuer,
//! audience, expiry, signature, nonce) are `openidconnect`'s; nothing here validates a
//! token by hand.
//!
//! The sign-in's `state` is stored as its digest with the nonce and where to return, and
//! the PKCE verifier is the value of a cookie only the browser that started the sign-in
//! holds, stored as its digest beside the state. The callback needs both, so a sign-in
//! cannot be finished in another browser, and the verifier is never stored at all.
//!
//! A refused or failed sign-in sends the browser back to the app, where it was or else to
//! the start, with a query parameter naming the problem for the app to say; the log keeps
//! the detail.

use std::sync::Arc;

use async_trait::async_trait;
use axum::Router;
use axum::extract::{Query, State};
use axum::http::header::LOCATION;
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use cairn_schema::{Email, Login, SignIn, Slug, Title};
use cairn_store::OAuthStateKind;
use openidconnect::core::{
    CoreAuthenticationFlow, CoreClient, CoreClientAuthMethod, CoreIdTokenClaims,
    CoreProviderMetadata,
};
use openidconnect::{
    AuthType, AuthorizationCode, ClientId, ClientSecret, CsrfToken, IssuerUrl, Nonce,
    PkceCodeChallenge, PkceCodeVerifier, RedirectUrl, Scope, TokenResponse,
};
use serde::{Deserialize, Serialize};
use url::Url;

use crate::accounts::Accounts;
use crate::cookies::{self, SESSION_COOKIE};
use crate::error::{AuthError, ConfigError};
use crate::layer::{AUTH_PATH, Authenticate};
use crate::lifetimes::{BROWSER_STEP_LIFETIME, SESSION_LIFETIME};
use crate::outbound::{Outbound, is_trusted_origin};
use crate::provider::{AuthProvider, Presented, Verdict};
use crate::secret::{digest, secrets_equal};

/// The OIDC provider's configuration.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OidcConfig {
    /// The provider's name.
    pub name: Slug,
    /// The issuer: https, or http on a loopback address.
    pub issuer: Url,
    /// Cairn's client id at the issuer.
    pub client_id: String,
    /// Cairn's client secret at the issuer, for a confidential client.
    pub client_secret: Option<String>,
}

/// The OIDC provider.
pub struct OidcProvider {
    inner: Arc<Inner>,
}

struct Inner {
    config: OidcConfig,
    accounts: Accounts,
    http: Outbound,
    redirect: RedirectUrl,
    login_cookie: String,
    secure: bool,
}

/// What a sign-in in progress stores under its `state`'s digest.
#[derive(Serialize, Deserialize)]
struct Pending {
    provider: String,
    nonce: String,
    verifier_digest: String,
    return_to: String,
}

impl OidcProvider {
    /// The provider for a deployment at the public `base` URL.
    ///
    /// # Errors
    ///
    /// The issuer is neither https nor http on loopback, or the HTTP client cannot start.
    pub fn new(config: OidcConfig, accounts: Accounts, base: &Url) -> Result<Self, ConfigError> {
        let refuse = |reason: String| ConfigError {
            provider: config.name.to_string(),
            reason,
        };
        if !is_trusted_origin(&config.issuer) {
            return Err(refuse(
                "the issuer must be https, or http on loopback".to_owned(),
            ));
        }
        let callback = format!("{}/callback", provider_path(&config.name));
        let callback = callback.trim_start_matches('/');
        let redirect = base
            .join(callback)
            .map_err(|error| refuse(error.to_string()))
            .map(RedirectUrl::from_url)?;
        let http = Outbound::new().map_err(refuse)?;
        let inner = Inner {
            login_cookie: format!("cairn_sign_in_{}", config.name),
            secure: base.scheme() == "https",
            config,
            accounts,
            http,
            redirect,
        };
        Ok(Self {
            inner: Arc::new(inner),
        })
    }
}

impl Inner {
    /// One discovery per sign-in step, so a rotated signing key needs nothing. Discovery,
    /// the key set, and the code exchange all go through `Outbound`, so an endpoint the
    /// issuer advertises over plain http is never called.
    async fn client(&self) -> Result<OidcClient, AuthError> {
        let issuer = IssuerUrl::from_url(self.config.issuer.clone());
        let metadata = CoreProviderMetadata::discover_async(issuer, &self.http)
            .await
            .map_err(|error| AuthError::Upstream(format!("discovery: {error}")))?;
        let auth_type = auth_type(&metadata);
        let secret = self.config.client_secret.clone().map(ClientSecret::new);
        let client_id = ClientId::new(self.config.client_id.clone());
        let client = CoreClient::from_provider_metadata(metadata, client_id, secret);
        Ok(client
            .set_auth_type(auth_type)
            .set_redirect_uri(self.redirect.clone()))
    }

    /// Starts a sign-in: stores its `state` and sends the browser to the issuer.
    async fn start(&self, return_to: &str) -> Result<Response, Failure> {
        let client = self.client().await?;
        let (challenge, verifier) = PkceCodeChallenge::new_random_sha256();
        let (url, state, nonce) = client
            .authorize_url(
                CoreAuthenticationFlow::AuthorizationCode,
                CsrfToken::new_random,
                Nonce::new_random,
            )
            .add_scope(Scope::new("email".to_owned()))
            .add_scope(Scope::new("profile".to_owned()))
            .set_pkce_challenge(challenge)
            .url();
        if !is_trusted_origin(&url) {
            return Err(
                AuthError::Upstream(format!("{url} is neither https nor this machine")).into(),
            );
        }
        let pending = Pending {
            provider: self.config.name.to_string(),
            nonce: nonce.secret().clone(),
            verifier_digest: digest(verifier.secret()).to_string(),
            return_to: return_to.to_owned(),
        };
        let kind = OAuthStateKind::LoginState;
        let held = self
            .accounts
            .hold(state.secret(), kind, &pending, BROWSER_STEP_LIFETIME);
        held.await?;
        let cookie = cookies::set(
            &self.login_cookie,
            verifier.secret(),
            &provider_path(&self.config.name),
            BROWSER_STEP_LIFETIME,
            self.secure,
        );
        Ok(redirect(url.as_str(), &[cookie]))
    }

    /// Finishes a sign-in: checks the state against this browser, exchanges the code, has
    /// the ID token verified, and signs the browser in, or sends it back refused: to where it
    /// started once the state is this browser's, else to the start.
    async fn finish(&self, headers: &HeaderMap, query: &Callback) -> Response {
        let Some(state) = &query.state else {
            let failure = Failure::new(SignInProblem::Declined, "the issuer answered no state");
            return self.refuse(&failure, "/");
        };
        let pending = match self.take_pending(headers, state).await {
            Ok(pending) => pending,
            Err(failure) => return self.refuse(&failure, "/"),
        };
        let return_to = pending.return_to.clone();
        match self.complete(headers, query, pending).await {
            Ok(response) => response,
            Err(failure) => self.refuse(&failure, &return_to),
        }
    }

    /// The rest of a sign-in whose state is this browser's: the code exchange, the ID
    /// token's checks, and the session.
    async fn complete(
        &self,
        headers: &HeaderMap,
        query: &Callback,
        pending: Pending,
    ) -> Result<Response, Failure> {
        let Some(code) = &query.code else {
            let error = query.error.as_deref().unwrap_or("no code");
            let detail = format!("the issuer did not sign in: {error}");
            return Err(Failure::new(SignInProblem::Declined, detail));
        };
        let verifier = cookies::read(headers, &self.login_cookie).unwrap_or_default();
        let client = self.client().await?;
        let exchange = client
            .exchange_code(AuthorizationCode::new(code.clone()))
            .map_err(|error| AuthError::Upstream(error.to_string()))?
            .set_pkce_verifier(PkceCodeVerifier::new(verifier));
        let tokens = exchange
            .request_async(&self.http)
            .await
            .map_err(|error| AuthError::Upstream(format!("code exchange: {error}")))?;
        let Some(id_token) = tokens.id_token() else {
            let detail = "the issuer returned no ID token";
            return Err(Failure::new(SignInProblem::Failed, detail));
        };
        let clock = self.accounts.clock().clone();
        let verifier = client
            .id_token_verifier()
            .set_time_fn(move || chrono_time(clock.now()));
        let nonce = Nonce::new(pending.nonce);
        let claims = id_token
            .claims(&verifier, &nonce)
            .map_err(|error| Failure::new(SignInProblem::Failed, format!("ID token: {error}")))?;
        let login = self.login(claims)?;
        self.sign_in(headers, &login, &pending.return_to).await
    }

    /// The pending sign-in `state` names, which only the browser holding its verifier
    /// cookie may finish. Taken either way, so a state is used once.
    async fn take_pending(&self, headers: &HeaderMap, state: &str) -> Result<Pending, Failure> {
        let pending = self
            .accounts
            .take::<Pending>(state, OAuthStateKind::LoginState)
            .await?;
        let pending = pending.filter(|pending| pending.provider == self.config.name.as_str());
        let Some(pending) = pending else {
            let detail = "no sign-in is waiting for this state";
            return Err(Failure::new(SignInProblem::Expired, detail));
        };
        let verifier = cookies::read(headers, &self.login_cookie).unwrap_or_default();
        if !secrets_equal(digest(&verifier).as_str(), &pending.verifier_digest) {
            let detail = "this sign-in was started in another browser";
            return Err(Failure::new(SignInProblem::OtherBrowser, detail));
        }
        Ok(pending)
    }

    /// The login an ID token's claims describe; its email only if the issuer marks it
    /// verified (H3).
    fn login(&self, claims: &CoreIdTokenClaims) -> Result<Login, Failure> {
        let subject: Title = claims.subject().as_str().parse().map_err(|_| {
            let detail = "the subject is not a usable identifier";
            Failure::new(SignInProblem::Failed, detail)
        })?;
        let email = claims
            .email()
            .and_then(|email| email.as_str().parse::<Email>().ok());
        let verified = claims.email_verified() == Some(true);
        let verified_emails = email.filter(|_| verified).into_iter().collect();
        let name = claims
            .name()
            .and_then(|name| name.get(None))
            .and_then(|name| name.as_str().parse::<Title>().ok());
        Ok(Login {
            provider: self.config.name.clone(),
            subject,
            name,
            verified_emails,
        })
    }

    /// Resolves the login and starts a new session in place of any the browser had.
    async fn sign_in(
        &self,
        headers: &HeaderMap,
        login: &Login,
        return_to: &str,
    ) -> Result<Response, Failure> {
        let user = self.accounts.resolve(login).await?;
        if let Some(token) = cookies::read(headers, SESSION_COOKIE) {
            self.accounts.end_session(&token).await?;
        }
        let session = self.accounts.start_session(&user).await?;
        let path = provider_path(&self.config.name);
        let set = [
            cookies::set(
                SESSION_COOKIE,
                session.expose(),
                "/",
                SESSION_LIFETIME,
                self.secure,
            ),
            cookies::clear(&self.login_cookie, &path, self.secure),
        ];
        Ok(redirect(return_to, &set))
    }

    /// Sends the browser back to `return_to` refused, if it is the app's (else to the app's
    /// start): the problem in its address, for the app to say, and the detail in the log, for
    /// whoever runs the host.
    fn refuse(&self, failure: &Failure, return_to: &str) -> Response {
        let problem = failure.problem.as_str();
        tracing::warn!(
            provider = %self.config.name,
            problem,
            detail = %failure.detail,
            "sign-in refused"
        );
        redirect(&with_problem(app_path(return_to), problem), &[])
    }
}

/// The query parameter a refused sign-in's address names its [`SignInProblem`] in; the app
/// reads it (generated for it by `mise run gen`).
pub const SIGN_IN_PROBLEM_PARAMETER: &str = "sign_in_problem";

/// `path` with [`SIGN_IN_PROBLEM_PARAMETER`] naming `problem`, beside the rest of its query
/// and before its fragment, replacing any it held however it was spelled.
fn with_problem(path: &str, problem: &str) -> String {
    let (rest, fragment) = path
        .split_once('#')
        .map_or((path, None), |(rest, fragment)| (rest, Some(fragment)));
    let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
    let named = format!("{SIGN_IN_PROBLEM_PARAMETER}={problem}");
    let pairs = query.split('&').filter(|pair| {
        let decoded = url::form_urlencoded::parse(pair.as_bytes()).next();
        decoded.is_some_and(|(name, _)| name != SIGN_IN_PROBLEM_PARAMETER)
    });
    let query: Vec<&str> = pairs.chain([named.as_str()]).collect();
    let mut location = format!("{path}?{}", query.join("&"));
    if let Some(fragment) = fragment {
        location.push('#');
        location.push_str(fragment);
    }
    location
}

/// `path` if it is the app's, else the app's start. A sign-in started by a server path (the
/// built-in OAuth server's authorize step) would start the same sign-in again there, and the
/// app is what says why it was refused.
fn app_path(path: &str) -> &str {
    let server = ["/api", "/.well-known", "/healthz"].iter().any(|prefix| {
        path.strip_prefix(prefix)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '?', '#']))
    });
    if server { "/" } else { path }
}

/// Where the provider `name`'s routes are served, and its login cookie is scoped.
fn provider_path(name: &Slug) -> String {
    format!("{AUTH_PATH}/{name}")
}

/// Where a browser starts a sign-in with the provider `name`.
pub(crate) fn sign_in_path(name: &Slug) -> String {
    format!("{}/sign-in", provider_path(name))
}

/// How Cairn presents its client secret at the token endpoint: HTTP Basic, the default
/// when the issuer lists nothing (the discovery specification's default), unless it lists only
/// the form post.
fn auth_type(metadata: &CoreProviderMetadata) -> AuthType {
    let methods = metadata.token_endpoint_auth_methods_supported();
    let supports = |method: &CoreClientAuthMethod| methods.is_none_or(|all| all.contains(method));
    if !supports(&CoreClientAuthMethod::ClientSecretBasic)
        && supports(&CoreClientAuthMethod::ClientSecretPost)
    {
        AuthType::RequestBody
    } else {
        AuthType::BasicAuth
    }
}

type OidcClient = openidconnect::core::CoreClient<
    openidconnect::EndpointSet,
    openidconnect::EndpointNotSet,
    openidconnect::EndpointNotSet,
    openidconnect::EndpointNotSet,
    openidconnect::EndpointMaybeSet,
    openidconnect::EndpointMaybeSet,
>;

/// `now` as the time `openidconnect` reads.
pub(crate) fn chrono_time(now: cairn_schema::Timestamp) -> chrono::DateTime<chrono::Utc> {
    let time =
        chrono::DateTime::from_timestamp(now.as_second(), now.subsec_nanosecond().unsigned_abs());
    time.unwrap_or_default()
}

/// Why a browser sign-in was refused, as the app is told it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SignInProblem {
    /// The provider signed the person in without marking their email verified, and Cairn
    /// knows people only by verified email: they verify it with the provider, then sign in
    /// again.
    UnverifiedEmail,
    /// No sign-in was waiting for this callback: it took too long, or was already finished.
    Expired,
    /// The sign-in was started in another browser.
    OtherBrowser,
    /// The provider did not sign the person in: they cancelled, or it refused them.
    Declined,
    /// Cairn could not finish the sign-in: the provider or the store failed, or the
    /// provider's answer could not be used.
    Failed,
}

impl SignInProblem {
    /// Every problem, for the app's list of them.
    pub const ALL: [SignInProblem; 5] = [
        SignInProblem::UnverifiedEmail,
        SignInProblem::Expired,
        SignInProblem::OtherBrowser,
        SignInProblem::Declined,
        SignInProblem::Failed,
    ];

    /// Its name in the address.
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            SignInProblem::UnverifiedEmail => "unverified_email",
            SignInProblem::Expired => "expired",
            SignInProblem::OtherBrowser => "other_browser",
            SignInProblem::Declined => "declined",
            SignInProblem::Failed => "failed",
        }
    }
}

/// Why a sign-in step failed: the problem the person is told, and the detail the log keeps.
#[derive(Debug)]
struct Failure {
    problem: SignInProblem,
    detail: String,
}

impl Failure {
    fn new(problem: SignInProblem, detail: impl Into<String>) -> Self {
        Self {
            problem,
            detail: detail.into(),
        }
    }
}

impl From<AuthError> for Failure {
    fn from(error: AuthError) -> Self {
        let problem = match error {
            AuthError::NoVerifiedEmail => SignInProblem::UnverifiedEmail,
            AuthError::Store(_)
            | AuthError::Random(_)
            | AuthError::Upstream(_)
            | AuthError::NoSuchToken => SignInProblem::Failed,
        };
        Self::new(problem, error.to_string())
    }
}

/// A 303 to `location`, setting `cookies`.
fn redirect(location: &str, set: &[HeaderValue]) -> Response {
    let mut response = StatusCode::SEE_OTHER.into_response();
    if let Ok(location) = HeaderValue::from_str(location) {
        response.headers_mut().insert(LOCATION, location);
    }
    for cookie in set {
        cookies::append(response.headers_mut(), cookie.clone());
    }
    response
}

/// Where a sign-in returns to: a path on this deployment, never another site.
pub(crate) fn local_path(return_to: Option<&str>) -> String {
    let path = return_to.unwrap_or("/");
    let local = path.starts_with('/')
        && !path.starts_with("//")
        && !path.contains('\\')
        && !path.chars().any(char::is_control);
    if local {
        path.to_owned()
    } else {
        "/".to_owned()
    }
}

#[derive(Deserialize)]
struct Start {
    return_to: Option<String>,
}

#[derive(Deserialize)]
struct Callback {
    code: Option<String>,
    state: Option<String>,
    /// The issuer's error code, when it did not sign the person in (RFC 6749, 4.1.2.1).
    error: Option<String>,
}

async fn start(State(inner): State<Arc<Inner>>, Query(query): Query<Start>) -> Response {
    let return_to = local_path(query.return_to.as_deref());
    match inner.start(&return_to).await {
        Ok(response) => response,
        Err(failure) => inner.refuse(&failure, &return_to),
    }
}

async fn finish(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
    Query(query): Query<Callback>,
) -> Response {
    inner.finish(&headers, &query).await
}

#[async_trait]
impl AuthProvider for OidcProvider {
    /// The OIDC provider signs a browser in through its routes; requests after that carry
    /// the session cookie, so a request on its own holds nothing of this provider's.
    async fn authenticate(&self, request: Presented<'_>) -> Verdict {
        let _ = request;
        Verdict::Absent
    }

    fn browser_sign_in(&self) -> Option<SignIn> {
        let name = &self.inner.config.name;
        Some(SignIn {
            provider: name.clone(),
            path: sign_in_path(name),
        })
    }

    /// `GET /api/auth/<name>/sign-in?return_to=<path>` and the issuer's callback.
    fn router(&self, _authenticator: Arc<dyn Authenticate>) -> Option<Router> {
        let name = &self.inner.config.name;
        let path = provider_path(name);
        let router = Router::new()
            .route(&sign_in_path(name), get(start))
            .route(&format!("{path}/callback"), get(finish))
            .with_state(Arc::clone(&self.inner));
        Some(router)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sign_in_returns_only_to_a_path_on_this_deployment() {
        let cases = [
            (None, "/"),
            (Some("/journeys/j_1?tab=next"), "/journeys/j_1?tab=next"),
            (Some("https://elsewhere.example"), "/"),
            (Some("//elsewhere.example/"), "/"),
            (Some("/\\elsewhere.example"), "/"),
            (Some("journeys"), "/"),
            (Some("/a\nb"), "/"),
        ];
        for (return_to, expected) in cases {
            assert_eq!(local_path(return_to), expected, "{return_to:?}");
        }
    }

    #[test]
    fn a_refused_sign_ins_problem_joins_the_query_before_the_fragment() {
        let cases = [
            ("/", "/?sign_in_problem=expired"),
            (
                "/journeys?tab=next",
                "/journeys?tab=next&sign_in_problem=expired",
            ),
            (
                "/journeys?sign_in_problem=failed&tab=next#n_1",
                "/journeys?tab=next&sign_in_problem=expired#n_1",
            ),
            ("/journeys?#n_1", "/journeys?sign_in_problem=expired#n_1"),
            ("/?%73ign_in_problem=failed", "/?sign_in_problem=expired"),
        ];
        for (path, expected) in cases {
            assert_eq!(with_problem(path, "expired"), expected, "{path}");
        }
    }

    #[test]
    fn a_refused_sign_in_goes_back_only_to_the_apps_paths() {
        let cases = [
            ("/journeys/j_1?tab=next", "/journeys/j_1?tab=next"),
            ("/apiary", "/apiary"),
            ("/api/oauth/authorize?client_id=c", "/"),
            ("/api", "/"),
            ("/.well-known/oauth-authorization-server", "/"),
            ("/healthz", "/"),
        ];
        for (path, expected) in cases {
            assert_eq!(app_path(path), expected, "{path}");
        }
    }

    /// Auth0 writes `updated_at` as an RFC 3339 string; the code exchange's answer, ID token
    /// included, must still be read.
    #[test]
    fn an_id_token_with_an_rfc3339_updated_at_is_read() {
        use base64::Engine;
        use base64::engine::general_purpose::URL_SAFE_NO_PAD;
        use openidconnect::core::CoreTokenResponse;
        use openidconnect::{OAuth2TokenResponse, TokenResponse};

        let part = |json: &str| URL_SAFE_NO_PAD.encode(json);
        let id_token = format!(
            "{}.{}.{}",
            part(r#"{"alg":"RS256","typ":"JWT"}"#),
            part(
                r#"{"iss":"https://issuer.example/","sub":"auth0|1","aud":"c","iat":1,"exp":2,"updated_at":"2026-12-28T10:11:54.108Z"}"#
            ),
            part("signature"),
        );
        let answer = format!(
            r#"{{"access_token":"a","token_type":"Bearer","expires_in":86400,"id_token":"{id_token}"}}"#
        );
        let parsed: CoreTokenResponse = serde_json::from_str(&answer).unwrap();
        assert_eq!(parsed.access_token().secret(), "a");
        assert!(parsed.id_token().is_some());
    }
}
