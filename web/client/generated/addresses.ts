// Generated from crates/schema by `mise run gen`; do not edit.
/** The path pattern of each page an agent may link a person to, by the app's address name. */
export const PATTERNS = {
  journey: "/journeys/:journey",
  journeyNode: "/journeys/:journey/nodes/:key",
  route: "/routes/:route",
  routeNode: "/routes/:route/nodes/:key",
  journeyProposal: "/journeys/:journey/proposals/:proposal",
  routeProposal: "/routes/:route/proposals/:proposal",
  deploymentProposal: "/identities/proposals/:proposal",
} as const;
