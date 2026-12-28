//! The browser cookies auth sets: the session, a login in progress, and why the last one
//! was refused. All are
//! `HttpOnly` (no script reads them), `SameSite=Lax` (sent on a top-level navigation back
//! from a provider, not on another site's form post or fetch), and `Secure` whenever the
//! deployment is served over https.

use std::time::Duration;

use axum::http::header::{COOKIE, SET_COOKIE};
use axum::http::{HeaderMap, HeaderValue};
use cookie::{Cookie, SameSite};

/// The session cookie.
pub const SESSION_COOKIE: &str = "cairn_session";

/// Why this browser's last sign-in was refused, read by the sign-ins answer: a
/// [`cairn_schema::SignInProblem`]'s name, kept until the browser signs in or starts again.
pub const SIGN_IN_PROBLEM_COOKIE: &str = "cairn_sign_in_problem";

/// The value of the cookie `name`, if the request carries one.
#[must_use]
pub fn read(headers: &HeaderMap, name: &str) -> Option<String> {
    let values = headers.get_all(COOKIE).into_iter();
    let found = values
        .filter_map(|value| value.to_str().ok())
        .flat_map(Cookie::split_parse)
        .filter_map(Result::ok)
        .find(|cookie| cookie.name() == name);
    found.map(|cookie| cookie.value().to_owned())
}

/// A `Set-Cookie` header setting `name` to `value` under `path` for `lifetime`.
#[must_use]
pub fn set(name: &str, value: &str, path: &str, lifetime: Duration, secure: bool) -> HeaderValue {
    let max_age = i64::try_from(lifetime.as_secs()).unwrap_or(i64::MAX);
    let cookie = Cookie::build((name, value))
        .path(path)
        .http_only(true)
        .same_site(SameSite::Lax)
        .secure(secure)
        .max_age(cookie::time::Duration::seconds(max_age));
    header(&cookie.build())
}

/// A `Set-Cookie` header removing `name` under `path`.
#[must_use]
pub fn clear(name: &str, path: &str, secure: bool) -> HeaderValue {
    let cookie = Cookie::build((name, ""))
        .path(path)
        .http_only(true)
        .same_site(SameSite::Lax)
        .secure(secure)
        .max_age(cookie::time::Duration::ZERO);
    header(&cookie.build())
}

/// Appends a `Set-Cookie` header.
pub fn append(headers: &mut HeaderMap, value: HeaderValue) {
    headers.append(SET_COOKIE, value);
}

fn header(cookie: &Cookie<'_>) -> HeaderValue {
    match HeaderValue::from_str(&cookie.to_string()) {
        Ok(value) => value,
        Err(error) => unreachable!("cookie names and values are ASCII: {error}"),
    }
}
