# A route is tried as the journey it would start

Question: when authoring or reviewing a route or a route proposal, how does an agent check what derived relevance, display states, and dates a journey started from it would have under chosen decision answers without creating a stored journey?

Call: `get_route` and `get_proposal` accept optional `answers` (and optional `start` date, defaulting to today) and return `trial`, the nodes of an in-memory journey started from that route version or route proposal on `start` with those answers recorded through the real `create_journey` and `answer` write path and derived once, never stored. Invalid answers return `trial_violations` without failing the read; a route proposal with its own violations skips the trial because its review already lists what prevents a valid graph. Trials apply to routes only: on a journey proposal, `answers` is refused with an argument error because hypothetical answers are already drafted directly into the proposal.

Alternatives: adding a separate `try_route` tool (more tool surface area for a read that belongs beside inspecting the route or proposal); deriving directly over a route graph with a special answer-overlay mode in derive (would duplicate answer validation and state-machine rules and risk drifting from a real journey); asking agents to create and discard a scratch journey proposal (only works on already-published route versions and leaves stray proposals in the store).

What would change it: a need to try a route with non-answer state (such as pre-completed work or filled roles) or interactive multi-step trials in the browser UI, which would argue for a fuller simulation input or dedicated endpoint.
