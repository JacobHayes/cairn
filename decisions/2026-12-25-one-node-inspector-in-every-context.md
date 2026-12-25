# One node inspector in every context

## Question

How should a selected node be rendered across journeys, published route versions, journey proposals, and route proposals?

## Call

One `NodePanel` component renders a node in every context using the same `Ready` view shape, header, and fixed fold order: Question, When it applies, Contents, Connections, Checklist and completion, Guidance, Dates, Effort, People, and (on live journeys) Notes and links and Details. Empty folds are omitted, and fold open/closed state is remembered per node kind.

- A route version or route proposal adapts its day-0 worker derivation (`RouteDerivation::derived`) into `Ready` via `routeReady`, so no section has a separate route code path.
- `live: boolean` gates live-only chrome and writes: status chip, owner, status sentence, actions, tickable checkboxes, rendered message drafts (non-live renders raw draft text with placeholders as written), live date bounds/pins, rank breakdown, and Notes and links / Details.
- Under a proposal layer, `NodePanel` renders over the proposal's after graph (or the before graph with a muted body for a removed node). One `fieldSection` table maps every authored node field and journey state key to its section; any fold whose mapped fields or state differ between before and after shows a Changed badge, starts open, and renders a muted Was block using the same section body over the before view.
- Estimate lives once in the Effort fold alongside any feeding days decision and weight, rather than inside Dates.

## Alternatives

- Keep separate read-only route and proposal diff panels alongside the journey inspector. Rejected because authored fields (guidance links, checklist completion requirements, roles, estimate, weight, help, answer type, and what a node unblocks) drift out of sync across contexts, and added proposal nodes hide their authored content behind a placeholder message.
- Run a second client-side derivation for route inspectors. Rejected because the WASM worker already derives every route graph once as a day-0 journey; exposing `RouteDerivation::derived` reuses that single derivation.

## What would change it

If route versions or proposals later gain an authored field that has no day-0 derivation equivalent, or if proposal review moves to inline side-by-side editing of every field in place.
