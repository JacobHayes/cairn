//! The auth crate's limits (PRACTICES, Explicit limits).

use std::time::Duration;

/// An outbound login call (an OIDC discovery or code exchange, the
/// IAP key set, a Google token exchange), and a whole request to the IAP relay's
/// endpoints, its body read included: a sign-in provider this slow is down, and the
/// sign-in fails.
pub const PROVIDER_CALL_DURATION_MAX: Duration = Duration::from_secs(10);
/// Requests in flight at the IAP relay's endpoints, per process: each sign-in or refresh is
/// one short request, so tens of users' clients stay far below this; since the token
/// endpoint, registration and the metadata are reachable without IAP, a flood of them holds
/// at most this many of the process's requests in flight.
pub const RELAY_REQUEST_IN_FLIGHT_COUNT_MAX: u32 = 16;
/// Exact https redirect URIs a deployment may allowlist on the IAP relay: a deployment lists
/// a handful of hosted callback pages, and each non-loopback registration or token request
/// checks against this list.
pub const RELAY_ALLOWED_REDIRECT_URI_COUNT_MAX: u32 = 32;
/// Bytes in one allowlisted https redirect URI on the IAP relay: the relay carries the
/// redirect URI both in the stateless client id and in Google's `state`, expanding it
/// roughly threefold in Google's authorization URL (`LINK_BYTES_MAX`, 4 KiB). 512 bytes
/// admits realistic callback URLs while leaving room for the rest of the authorization URL.
pub const RELAY_ALLOWED_REDIRECT_URI_BYTES_MAX: u32 = 512;
/// Bytes in one serialized relay client registration (`Client` JSON): the relay puts the
/// base64url-encoded registration in `client_id` and base64url-encodes `client_id` again in
/// Google's `state` (about 16/9 expansion inside `LINK_BYTES_MAX`), so bounding the
/// registration rejects clients whose ids could never fit in Google's authorization URL.
pub const RELAY_CLIENT_BYTES_MAX: u32 = 1024;
/// How soon after a try at fetching Google's IAP key set, failed or not, another may be
/// made: rotation is rare, and neither a stream of forged key ids nor an outage at Google
/// may fetch on every request.
pub const IAP_KEY_SET_REFETCH_INTERVAL_MIN: Duration = Duration::from_secs(60);
/// How long a fetched IAP key set is trusted before it is fetched again: a key Google
/// withdraws stops verifying within this, at one fetch an hour.
pub const IAP_KEY_SET_AGE_MAX: Duration = Duration::from_hours(1);
/// The longest an IAP assertion may last, issue to expiry, before the clock skew at either
/// end: IAP's own last ten minutes, so a longer one was not issued as IAP issues them.
pub const IAP_ASSERTION_LIFETIME_MAX: Duration = Duration::from_mins(10);
/// The clock skew allowed between IAP and this machine when reading an assertion's issue
/// and expiry times: IAP's assertions last ten minutes, and NTP keeps clocks well inside this.
pub const IAP_ASSERTION_CLOCK_SKEW_MAX: Duration = Duration::from_secs(30);

// A relay registration is carried inside `client_id` and `state` (two base64url layers),
// plus the chosen `redirect_uri` once more; keeping both caps well inside `LINK_BYTES_MAX`
// leaves room for the rest of Google's authorization URL.
const _: () = assert!(
    RELAY_ALLOWED_REDIRECT_URI_BYTES_MAX < RELAY_CLIENT_BYTES_MAX
        && RELAY_CLIENT_BYTES_MAX * 2 + RELAY_ALLOWED_REDIRECT_URI_BYTES_MAX * 2
            < cairn_schema::limits::LINK_BYTES_MAX
);
