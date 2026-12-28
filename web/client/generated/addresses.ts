// Generated from crates/schema and crates/auth by `mise run gen`; do not edit.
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
/** The query parameter a refused sign-in's address names why in, and every name it takes. */
export const SIGN_IN_PROBLEM_PARAMETER = "sign_in_problem";
export const SIGN_IN_PROBLEMS = ["unverified_email", "expired", "other_browser", "declined", "failed"] as const;
