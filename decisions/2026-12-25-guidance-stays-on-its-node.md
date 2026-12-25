# Guidance stays on its node

Question: should resources and checklist items carry conditions, and should routes hold shared resources referenced by key?

Call: no to both, for now. A node's description, help, and resources are unconditional, and every resource belongs to one node. Variant prose goes as labelled paragraphs in the node's description; shared prose goes on the holding group or in one linked `reference` document.

Why: variant prose changes no structure (no checklist item, guard, owner, or date differs by answer), so showing a labelled paragraph does no harm, whereas conditional resources would add a second layer of relevance across every UI and engine surface just for prose. Shared resources would add a new keyed collection with references, removal cascades, insertion and save mapping, and editors, even though drifting prose causes no derived error (unlike estimates or role membership).

Alternatives: `relevant_when` on resources and checklist items; route-level shared resources by key; inheriting a container's resources onto every descendant (wrong targeting for advice shared across stages).

What would change it: a route where the same guidance sits on many nodes and changes frequently, or where an answer changes what completion evidence a node requires (which would argue for conditional checklist items first).
