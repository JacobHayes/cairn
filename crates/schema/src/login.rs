//! Who a sign-in is (ARCHITECTURE, Auth): the login an auth provider vouches for, which
//! the auth crate resolves to a user and the API, MCP, and service layers share (H1, H3).

use std::collections::BTreeSet;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::id::Slug;
use crate::text::{Email, Title};

// ARCHITECTURE: Auth.
/// An account at one auth provider, keyed by the provider's configured name and its own
/// subject for the account. A user owns many.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct Login {
    /// The provider, by its configured name.
    pub provider: Slug,
    /// The provider's stable subject for the account.
    pub subject: Title,
    /// The name the provider gives the account, when it gives a person's name: never a
    /// username, an email, or a stand-in for one. It names the identity a sign-in creates (H3).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<Title>,
    /// H3: only the emails the provider's issuer marks verified; an unverified email never
    /// matches an identity or links a user.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub verified_emails: BTreeSet<Email>,
}

// ARCHITECTURE: Auth.
/// The browser sign-ins a host offers, answered to anyone so the app can offer them before
/// anyone is signed in, and why this browser's last sign-in was refused, if it was.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SignIns {
    /// One for each provider a person signs in with in the browser, in the order the host
    /// asks them; empty when the host signs people in with no step of its own (behind a
    /// proxy that names them, or a development user).
    pub sign_ins: Vec<SignIn>,
    /// Why this browser's last sign-in was refused, until it signs in or starts again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<SignInProblem>,
}

/// One browser sign-in: a provider the browser is sent to and comes back from.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SignIn {
    /// The provider, by its configured name.
    pub provider: Slug,
    /// Where a browser starts it: a path on this host, taking `return_to`, the path on this
    /// host to come back to.
    pub path: String,
}

/// Why a browser sign-in was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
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
