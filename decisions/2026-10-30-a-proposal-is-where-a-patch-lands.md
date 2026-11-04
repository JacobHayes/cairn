# A proposal is where a patch lands

Question: should a proposal be made by the write that would have applied the change, rather than by tools and endpoints of its own taking a second shape for the same mutations?

Call: yes. `apply_patch`, `update_journey_state` and the patches endpoint take an optional `proposal` and `proposal_revision`. Without them the write applies. With `proposal`, its mutations go into that proposal: a new id creates it (the note is its title), an existing one is extended at the editing revision the writer saw. Saving folds a change to something the proposal adds into that addition (decisions/2026-11-04-a-proposal-holds-its-net-draft.md). Extending is an engine mutation, so a resubmitted write is answered from its receipt. `edit_proposal` only replaces, refreshes or discards. A proposal records one revision, so a write that names a proposal names no deployment revision. The app offers "Propose instead" on the node and breakdown forms. Review shows the proposal as a layer over its destination, with apply and discard.

Alternatives: a draft that is a proposal from the start, or a branch of the destination (merge and rebase, more concepts than review needs); a separate create tool beside the field (two ways to say one thing).

What would change it: drafts whose later changes cannot fold into what they add (state moves whose order matters), read back so often that a draft would need to be a graph of its own.
