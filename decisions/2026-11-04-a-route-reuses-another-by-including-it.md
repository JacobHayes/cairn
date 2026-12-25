# A route reuses another route by including it

Question: how should one route reuse another route without copying stale nodes into the outer
route's versions?

Call: an empty group in a route carries an optional `includes` field naming another route's id.
The outer route stores only that reference; the group keeps its own condition, edges, date rules,
and participations, and holds no children of its own. Publishing a route version validates the
expanded graph against the latest published version of each included route, rejecting cycles,
missing or retired targets, and invariant violations at the include group. When a journey starts
from the route (or the route is inserted into a journey), every include expands transitively in
tree order using the included route's latest published version at that moment, reusing the
insertion planner's role mapping, kind mapping, and key minting, stripping `final` from copied
milestones, and clearing `includes` on the host group. Once expanded, the copied nodes belong to
the journey with lineage recorded on each copied root, and replaying the creation event rebuilds
the exact graph without re-resolving "latest".

Note on publishing an included route: publishing a new version of an included route (for example,
version 2) does not re-validate already-published versions of outer routes that include it.
Published route versions are immutable; if a newer version of an included route introduces an
incompatibility (such as exceeding depth or node limits when combined with an outer route), that
failure is caught when a new journey starts from the outer route or when the outer route next
publishes.

Alternatives: pinning `includes` to a specific version number (forces every outer route to
publish a new version whenever a shared checklist or review route improves); copying nodes into
the outer route at author time (goes stale silently, the same problem as inserting into a route);
expanding includes lazily on read (breaks event replay, prevents journey-local edits to copied
nodes, and entangles journeys with later route edits).

What would change it: teams needing strict version-pinning on includes so an outer route's
behavior never changes when an included route publishes, or needing automatic re-validation of
all outer routes whenever an included route publishes.
