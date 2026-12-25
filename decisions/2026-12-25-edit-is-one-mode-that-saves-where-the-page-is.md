# Edit is one mode that saves where the page is

## Question

How should structural editing work across journeys, route versions, journey proposals, and route proposals?

## Call

There is one editing mode everywhere. When edit mode is on (on a journey, on the latest version of a route, or under any open, non-stale proposal with a graph), each structural fold of `NodePanel` renders its editor in place under the same fold title and in the same order:

- Head and lead hold basics (title, id, description, and milestone flags) alongside the node's header.
- Question, When it applies, Contents, Connections (including Where it sits), Checklist and completion, Guidance, Dates, Effort, and People each show their editor in place, with empty folds displayed so an author can add missing fields.
- Live-only folds (Notes and links, Details) remain read-only and start folded.
- `useNodeForm` backs the node's fields with one tab-kept draft, live WASM preview, field-level violations, and one sticky foot bar (Save changes, Discard changes, violation count). Independent structural editors (edges, place, breakdown, guidance, roles) save immediately.
- Every save lands immediately where the page is: on the journey itself, or into the open proposal on screen (whether yours or someone else's) at its current revision. Review item choices and Drop save immediately via `edit_proposal`; there is no tab-side proposal edit buffer.
- Under a proposal in edit mode, an added or changed node's panel foot offers Undo its changes, dropping every mutation whose subject is that node in one `edit_proposal` call; the rail keeps All its changes with per-mutation Drop.

## Alternatives

- Stack a separate `AuthoringPanel` below `NodePanel` and keep a third tab-buffered mutation editor for proposals. Rejected because stacking duplicates sections and creates long scroll, and tab-buffered proposal edits block Apply, diverge between journey and route proposals, and require extra clicks to resolve review choices.
- Save every field keystroke immediately without a form bar. Rejected because multi-field edits (such as changing a decision's answer type and choices together, or adjusting date rules) need live WASM preview and atomic validation before writing.

## What would change it

If proposals later need multi-mutation batching across several nodes before previewing, or if offline/queued proposal drafting requires client-side buffering across multiple server round-trips.
