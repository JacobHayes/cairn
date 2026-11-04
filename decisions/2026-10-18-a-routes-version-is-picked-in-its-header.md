# A route's version is picked in its header

Question: where does a person say which version of a route they are looking at, and what does the bare address mean?

Call: one page per route, with a version selector in its header listing every published version, newest first, the newest marked latest. Picking keeps the view and the view state. The bare address is the latest version. A link that names a version always carries `?version=<n>`, so a saved link keeps meaning that version after newer ones are published. A node address names a node of the graph shown; a version's node opens read-only. Under a proposal the selector is not shown: the proposal's band says what it changes, and the page shows the version the proposal would leave.

Alternatives: separate pages for each version (several frames to keep alike); a tab row of versions (does not scale); a pinned bare address (a link would silently change meaning when a version is published).

What would change it: routes with many versions, which may need a search in the selector.
