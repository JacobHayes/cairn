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
/// anyone is signed in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct SignIns {
    /// One for each provider a person signs in with in the browser, in the order the host
    /// asks them. A provider that names people with no step of theirs (a proxy, or a
    /// development user) offers none.
    pub sign_ins: Vec<SignIn>,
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
