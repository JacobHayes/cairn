//! Dynamic client registration (RFC 7591) for MCP clients (I2), shared by the built-in
//! server and the IAP relay: an open endpoint, public clients only (no client secret; PKCE
//! protects the code), and redirect URIs each server's [`Policy`] allows.
//!
//! A registered client is not stored: its id is its registration (name and redirect URIs)
//! encoded, and every use decodes and checks it again under the server's policy.
//! Registration is open to anyone, so a stored record would vouch for nothing a forged id
//! could not claim; the checks on the redirect URIs are what protect a user, and they run
//! on every authorization.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use cairn_schema::{Limit, Title};
use serde::{Deserialize, Serialize};
use url::Url;

use crate::limits::{
    RELAY_ALLOWED_REDIRECT_URI_BYTES_MAX, RELAY_ALLOWED_REDIRECT_URI_COUNT_MAX,
    RELAY_CLIENT_BYTES_MAX,
};
use crate::outbound::is_trusted_origin;

/// The prefix of every client id this server issues.
const CLIENT_ID_PREFIX: &str = "client_";

/// The parameters an authorization response carries, which a registered redirect URI may
/// not set itself: the answer appends them, so a URI holding one would deliver two.
const RESPONSE_PARAMETERS: [&str; 6] = [
    "code",
    "state",
    "iss",
    "error",
    "error_description",
    "error_uri",
];

/// Which redirect URIs a server allows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RedirectPolicy {
    /// Any https URI or loopback http URI, matched exactly.
    TrustedOrigins,
    /// Any loopback http URI (matched on any port, RFC 8252 section 7.3), plus these
    /// exact https URIs configured by the deployment.
    LoopbackOr(Vec<String>),
}

/// What a server registers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Policy {
    /// Which redirect URIs may be registered and how they are matched.
    pub redirects: RedirectPolicy,
    /// The grant types it offers, `authorization_code` first.
    pub grant_types: &'static [&'static str],
}

/// The built-in server: any https or loopback client, codes only (its tokens last until
/// revoked, so there is nothing to refresh).
pub const BUILT_IN: Policy = Policy {
    redirects: RedirectPolicy::TrustedOrigins,
    grant_types: &["authorization_code"],
};

impl Policy {
    /// The IAP relay: loopback clients, plus any exact https redirect URIs the deployment
    /// configured, with refresh tokens for Google's hour-long ID token.
    #[must_use]
    pub fn relay(allowed_redirect_uris: Vec<String>) -> Self {
        Self {
            redirects: RedirectPolicy::LoopbackOr(allowed_redirect_uris),
            grant_types: &["authorization_code", "refresh_token"],
        }
    }
}

/// Checks the allowlist of exact https redirect URIs configured for the IAP relay, collecting
/// every violation without echoing raw URLs (which might hold credentials).
///
/// # Errors
///
/// Returns every violation when the list exceeds `RELAY_ALLOWED_REDIRECT_URI_COUNT_MAX` or
/// any entry is not a valid allowlisted https redirect URI.
pub fn check_allowed_redirect_uris(uris: &[String]) -> Result<(), Vec<String>> {
    let mut errors = Vec::new();
    if uris.len() > RELAY_ALLOWED_REDIRECT_URI_COUNT_MAX as usize {
        errors.push(format!(
            "at most {RELAY_ALLOWED_REDIRECT_URI_COUNT_MAX} allowed redirect URIs"
        ));
    }
    for (index, uri) in uris.iter().enumerate() {
        if let Err(reason) = check_allowed_redirect_uri(uri) {
            errors.push(format!("entry {index}: {reason}"));
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors)
    }
}

/// Checks one exact https redirect URI configured for the IAP relay without echoing the input.
fn check_allowed_redirect_uri(uri: &str) -> Result<(), String> {
    if uri.is_empty() || uri.trim() != uri {
        return Err("empty or padded".to_owned());
    }
    if uri.len() > RELAY_ALLOWED_REDIRECT_URI_BYTES_MAX as usize {
        return Err(format!(
            "longer than {RELAY_ALLOWED_REDIRECT_URI_BYTES_MAX} bytes"
        ));
    }
    let url = Url::parse(uri).map_err(|error| format!("not a valid URL: {error}"))?;
    if !uri.starts_with("https://") || url.scheme() != "https" || url.host().is_none() {
        return Err("must be an https URL".to_owned());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("must not include credentials".to_owned());
    }
    if url.fragment().is_some() {
        return Err("a redirect URI has no fragment".to_owned());
    }
    if sets_response_parameter(&url) {
        return Err("a redirect URI does not set a parameter of the answer".to_owned());
    }
    if url.as_str() != uri {
        return Err("must be a canonical https URL".to_owned());
    }
    Ok(())
}

fn is_loopback_http(url: &Url) -> bool {
    url.scheme() == "http" && is_trusted_origin(url)
}

fn sets_response_parameter(url: &Url) -> bool {
    url.query_pairs()
        .any(|(name, _)| RESPONSE_PARAMETERS.contains(&name.as_ref()))
}

/// A registered client, as its id encodes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Client {
    /// The name the client registered, shown when a user is asked to allow it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<Title>,
    /// Where codes may be sent.
    pub redirect_uris: Vec<String>,
}

/// Why a registration or a client id is not accepted, as RFC 7591 names it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ClientError {
    /// The error code.
    pub code: &'static str,
    /// What is wrong.
    pub description: String,
}

/// An RFC 7591 registration request: the fields this server reads. Others, such as the
/// grants and response types asked for, are ignored, as the RFC allows: the answer says
/// what the server offers.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct Registration {
    /// Where codes may be sent.
    #[serde(default)]
    pub redirect_uris: Vec<String>,
    /// The client's name.
    pub client_name: Option<String>,
}

impl Client {
    /// The client a registration describes, under `policy`.
    ///
    /// # Errors
    ///
    /// The name is not a title, or a redirect URI is not allowed.
    pub fn register(registration: Registration, policy: &Policy) -> Result<Self, ClientError> {
        let name = match registration.client_name.as_deref().map(str::parse::<Title>) {
            None => None,
            Some(Ok(name)) => Some(name),
            Some(Err(error)) => {
                return Err(client_error(
                    "invalid_client_metadata",
                    format!("client_name: {error}"),
                ));
            }
        };
        let client = Client {
            name,
            redirect_uris: registration.redirect_uris,
        };
        client.check(policy)?;
        Ok(client)
    }

    /// The client an id names, checked as at registration under `policy`.
    ///
    /// # Errors
    ///
    /// The id is not one this server issues, or what it encodes is not allowed.
    pub fn from_id(id: &str, policy: &Policy) -> Result<Self, ClientError> {
        let unknown = || client_error("invalid_client", "unknown client_id".to_owned());
        let encoded = id.strip_prefix(CLIENT_ID_PREFIX).ok_or_else(unknown)?;
        let json = URL_SAFE_NO_PAD.decode(encoded).map_err(|_| unknown())?;
        let client: Client = serde_json::from_slice(&json).map_err(|_| unknown())?;
        client.check(policy)?;
        Ok(client)
    }

    /// The client's id: its registration, encoded.
    #[must_use]
    pub fn id(&self) -> String {
        let json = match serde_json::to_vec(self) {
            Ok(json) => json,
            Err(error) => unreachable!("a client serializes: {error}"),
        };
        format!("{CLIENT_ID_PREFIX}{}", URL_SAFE_NO_PAD.encode(json))
    }

    /// Whether `uri` is one of the client's redirect URIs: compared exactly, except loopback
    /// http URIs under a loopback-or-allowlist policy, which match on any port (RFC 8252
    /// section 7.3).
    #[must_use]
    pub fn redirects_to(&self, uri: &str, policy: &Policy) -> bool {
        let loopback_key = |candidate: &str| {
            let mut url = Url::parse(candidate).ok()?;
            if !is_loopback_http(&url) {
                return None;
            }
            url.set_port(None).ok()?;
            Some(String::from(url))
        };
        match &policy.redirects {
            RedirectPolicy::TrustedOrigins => self.redirect_uris.iter().any(|known| known == uri),
            RedirectPolicy::LoopbackOr(_) => match loopback_key(uri) {
                Some(asked) => self
                    .redirect_uris
                    .iter()
                    .any(|known| loopback_key(known).as_deref() == Some(asked.as_str())),
                None => self.redirect_uris.iter().any(|known| known == uri),
            },
        }
    }

    /// At least one redirect URI, each allowed, and the whole within the body limit.
    fn check(&self, policy: &Policy) -> Result<(), ClientError> {
        let redirect = |reason: String| client_error("invalid_redirect_uri", reason);
        if self.redirect_uris.is_empty() {
            return Err(redirect("at least one redirect URI".to_owned()));
        }
        for uri in &self.redirect_uris {
            let refuse = |reason: &str| redirect(format!("{uri}: {reason}"));
            let Ok(url) = Url::parse(uri) else {
                return Err(refuse("not a URL"));
            };
            if url.fragment().is_some() {
                return Err(refuse("a redirect URI has no fragment"));
            }
            if sets_response_parameter(&url) {
                return Err(refuse(
                    "a redirect URI does not set a parameter of the answer",
                ));
            }
            match &policy.redirects {
                RedirectPolicy::TrustedOrigins => {
                    if !is_trusted_origin(&url) {
                        return Err(refuse("only https, or http to a loopback address"));
                    }
                }
                RedirectPolicy::LoopbackOr(allowed) => {
                    if !is_loopback_http(&url) && !allowed.iter().any(|entry| entry == uri) {
                        let reason = if allowed.is_empty() {
                            "only http to a loopback address"
                        } else {
                            "only http to a loopback address, or an allowed redirect URI"
                        };
                        return Err(refuse(reason));
                    }
                }
            }
        }
        let size = serde_json::to_vec(self).map_or(usize::MAX, |json| json.len());
        match &policy.redirects {
            RedirectPolicy::TrustedOrigins => Limit::BodyBytes
                .check(size)
                .map_err(|error| client_error("invalid_client_metadata", error.to_string())),
            RedirectPolicy::LoopbackOr(_) => {
                if size > RELAY_CLIENT_BYTES_MAX as usize {
                    Err(client_error(
                        "invalid_client_metadata",
                        format!("registration exceeds {RELAY_CLIENT_BYTES_MAX} bytes"),
                    ))
                } else {
                    Ok(())
                }
            }
        }
    }
}

fn client_error(code: &'static str, description: String) -> ClientError {
    ClientError { code, description }
}
