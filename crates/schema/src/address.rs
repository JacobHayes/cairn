//! The pages of the web app an agent may link a person to (PRD: C16): the one owner of their
//! path patterns. The app's router reads the same patterns, generated from [`PATTERNS`] by
//! `mise run gen`, so a link the server builds and a page the app serves cannot drift apart.

use std::fmt;

use crate::domain::Domain;
use crate::id::{JourneyId, NodeKey, ProposalId, RouteId};
use crate::number::VersionNumber;

/// Each linkable pattern by the app's address name, with its path: the text the app's
/// `addresses.ts` is generated from. A `:name` segment takes the id or key of that name.
pub const PATTERNS: [(&str, &str); 7] = [
    ("journey", "/journeys/:journey"),
    ("journeyNode", "/journeys/:journey/nodes/:key"),
    ("route", "/routes/:route"),
    ("routeNode", "/routes/:route/nodes/:key"),
    ("journeyProposal", "/journeys/:journey/proposals/:proposal"),
    ("routeProposal", "/routes/:route/proposals/:proposal"),
    ("deploymentProposal", "/identities/proposals/:proposal"),
];

/// The deployment's public URL, as links are built from it: without a trailing `/`, so a
/// path follows it directly.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PublicOrigin(String);

impl PublicOrigin {
    /// The origin of the deployment served at `public_url`.
    #[must_use]
    pub fn new(public_url: &str) -> Self {
        Self(public_url.trim_end_matches('/').to_owned())
    }
}

impl fmt::Display for PublicOrigin {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

/// A page of the web app an agent may link a person to (PRD: C16).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WebAddress {
    /// A journey.
    Journey(JourneyId),
    /// A node of a journey.
    JourneyNode(JourneyId, NodeKey),
    /// A route: its latest version, or the published `version` when one is named.
    Route {
        /// The route.
        route: RouteId,
        /// The published version shown instead of the latest.
        version: Option<VersionNumber>,
    },
    /// A proposal, under its destination.
    Proposal(Domain, ProposalId),
}

impl WebAddress {
    /// The page of `destination`'s own result: a journey's or a route's page; the deployment
    /// has none to link.
    #[must_use]
    pub fn of_domain(destination: &Domain) -> Option<Self> {
        match destination {
            Domain::Journey(journey) => Some(Self::Journey(journey.clone())),
            Domain::Route(route) => Some(Self::Route {
                route: route.clone(),
                version: None,
            }),
            Domain::Deployment => None,
        }
    }

    /// The page's path, with `?version=N` when a route's version is named. Ids and keys are
    /// slugs, so nothing in it needs escaping.
    #[must_use]
    pub fn path(&self) -> String {
        match self {
            Self::Journey(journey) => format!("/journeys/{journey}"),
            Self::JourneyNode(journey, key) => format!("/journeys/{journey}/nodes/{key}"),
            Self::Route {
                route,
                version: None,
            } => format!("/routes/{route}"),
            Self::Route {
                route,
                version: Some(version),
            } => format!("/routes/{route}?version={version}"),
            Self::Proposal(Domain::Journey(journey), proposal) => {
                format!("/journeys/{journey}/proposals/{proposal}")
            }
            Self::Proposal(Domain::Route(route), proposal) => {
                format!("/routes/{route}/proposals/{proposal}")
            }
            Self::Proposal(Domain::Deployment, proposal) => {
                format!("/identities/proposals/{proposal}")
            }
        }
    }

    /// The page's absolute address on the deployment at `origin`.
    #[must_use]
    pub fn url(&self, origin: &PublicOrigin) -> String {
        format!("{origin}{}", self.path())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn journey() -> JourneyId {
        "j_one".parse().expect("a journey id")
    }

    fn route() -> RouteId {
        "vendor-evaluation".parse().expect("a route id")
    }

    fn node() -> NodeKey {
        "n_0001".parse().expect("a node key")
    }

    fn proposal() -> ProposalId {
        "pr_one".parse().expect("a proposal id")
    }

    /// Each kind of address fills the pattern of its own name: a route proposal never takes
    /// the journey's.
    #[test]
    fn each_address_fills_its_own_pattern() {
        let version: VersionNumber = 2.try_into().expect("a version");
        let cases = [
            (WebAddress::Journey(journey()), "/journeys/j_one"),
            (
                WebAddress::JourneyNode(journey(), node()),
                "/journeys/j_one/nodes/n_0001",
            ),
            (
                WebAddress::Route {
                    route: route(),
                    version: None,
                },
                "/routes/vendor-evaluation",
            ),
            (
                WebAddress::Route {
                    route: route(),
                    version: Some(version),
                },
                "/routes/vendor-evaluation?version=2",
            ),
            (
                WebAddress::Proposal(Domain::Journey(journey()), proposal()),
                "/journeys/j_one/proposals/pr_one",
            ),
            (
                WebAddress::Proposal(Domain::Route(route()), proposal()),
                "/routes/vendor-evaluation/proposals/pr_one",
            ),
            (
                WebAddress::Proposal(Domain::Deployment, proposal()),
                "/identities/proposals/pr_one",
            ),
        ];
        for (address, path) in cases {
            assert_eq!(address.path(), path);
        }
    }

    /// The public URL's trailing slash is dropped, so no link has a double slash.
    #[test]
    fn the_origin_leads_the_path() {
        let origin = PublicOrigin::new("https://cairn.example/");
        let url = WebAddress::Journey(journey()).url(&origin);
        assert_eq!(url, "https://cairn.example/journeys/j_one");
    }
}
