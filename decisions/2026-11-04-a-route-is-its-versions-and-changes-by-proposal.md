# A route is its versions, and every change to it is a proposal that publishes the next

**Question.** How few states does a route need, so that people find Edit, nothing a person does is written outside a review, and an agent's change passes one gate?

**Call.** A route is its header and its immutable versions. A patch that changes its structure publishes the next version; creating a route publishes version 1. The pending change is always a proposal: an agent's, an import's, a saved journey's, or a person's own, which the first edit in the editor creates and later edits extend. Applying it publishes. The editor is the journey's edit mode; under a proposal one band carries the edit tools, Publish and Done. A proposal's id is derived from what it carries where a client may send it again (an import: the patch id and the file's content), so a repeat finds the proposal it made. A proposal that removes a node the route holds names everything the removal takes with it, and a publish that would leave a node unaccounted for is refused with the names.

**Alternatives.** Keep a shared draft as the one pending change and have agents write into it (one shared container mixes everyone's half-finished work and cannot be reviewed or dropped per change); keep both and auto-publish on apply (two containers still stacked, and a person's edits would still land outside any review); publish on every form save (a version per keystroke, and journeys could start from a half-edited route).

**What would change it.** Authors who need several people to build one unpublished change together over days, which a shared proposal already allows; or versions piling up enough to need squashing.
