# A violation is a mark on its node

## Question

How should hard graph violations from proposal previews and live edit previews be surfaced across the canvas, lists, node inspector, and proposal rail?

## Call

One shared `Finding` component renders a hard graph violation as a fixed 16px x 16px filled square in error ink (matching blocked's square shape so shape and colour both carry meaning), wrapped in a toggletip (`Tip`, `kind="describe"`, `tap`) so hover, tap, and keyboard focus all reach the engine's violation message(s). Clicking selects the node, and there is no dismiss button because hard violations must be fixed.

- One pure helper (`violationsByNode(violations, graph)`) maps preview violations whose subject names a node present in the displayed graph; every surface reads it so cards, collapsed roll-ups, tiles, list rows, the inspector, and the rail agree.
- On canvas cards, the mark sits at the end of the head just before the expand/collapse control with `flex: none`; if the head is tight, the kind label truncates first and the title line is untouched.
- On collapsed containers, group frames, and zoomed-out tiles, intersecting hidden descendant keys (`card.rolledUp`, plus tile-hidden children) with `violationsByNode` yields a numeric count beside the mark and a toggletip naming up to three offending node titles in quotes (`2 inside: "A", "B"`, with `, and N more` past three; never raw keys), requiring no Rust or WASM changes.
- On list rows, the same 16px mark sits in the title cell for both journey and route lists.
- In `NodePanel`, one line per violation on the node (16px mark plus message) sits directly under the head; in edit mode, field-level violation messages remain at their offending fields too, and live edit preview violations publish to canvas cards and list rows.
- In the proposal rail, only violations whose target node exists in the displayed graph are omitted from the bullet list and summarised as one clickable lead jump button (`"1 problem on its nodes"` / `"N problems on its nodes"`) that selects and centres the first marked node in tree order. Graph-level violations and violations targeting unrendered nodes (such as an invalid `add_node` when preview returns no after graph) remain listed in the rail so no violation is ever hidden.

## Alternatives

- Keep all violations only as text bullets in the proposal rail. Rejected because on a large graph the reviewer must hunt for the offending node by name, and collapsed containers give no sign that a broken descendant sits inside.
- Filter every violation with a `node` subject out of the proposal rail without checking whether that node exists in the displayed graph. Rejected because when a proposal preview fails and returns no after graph, the canvas shows the before graph; an invalid `add_node` has no card on screen and would be silently hidden.
- Compute violation roll-ups in the Rust engine's `level` projection. Rejected because `Card.rolledUp` already carries every rolled-up descendant key, so intersecting in the web client avoids WASM and schema changes.

## What would change it

If the engine introduces non-blocking finding severities alongside hard violations, or if proposal previews render speculative invalid added nodes as ghost cards on the canvas.
