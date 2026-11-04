# A proposal holds its net draft

Question: a writer who corrects an open proposal by adding mutations to it leaves the edit
history in the proposal (a node added then renamed, or added then removed), and its reviewer
reads that history. Re-sending the whole draft to avoid it costs the whole draft. How does a
small correction stay cheap and the proposal read as its end state?

Call: on every save, the engine folds each later change to something the proposal itself adds
(a node, role, kind or resource, or a node's requirement) into that addition, and drops an
addition together with the removal that cancels it. A repeated field change on an existing node
keeps only the last. State moves are never folded, since their position matters, and they, an
insertion, a lifecycle change, and a removal that is not folded away each stop anything before
them from being folded into by what follows. A fold is made only when the change it replaces would have been accepted where it
stood, judged against the destination as it stands, so nothing apply would refuse is hidden and
the proposal's review lists the same violations as the unfolded draft; the algorithm is
documented beside the fold. Passes repeat until one drops nothing, so folding what is folded
changes nothing. A proposal save loads its destination for this; a discard does not. A key the draft adds
and removes is not retired, since the node never reached the destination. A property test holds
folding to apply as the unfolded list does. Writers keep using the ordinary mutations; nothing
new is offered.

Alternatives: a patch op on `edit_proposal` addressing a mutation by position (agents would
track positions in a list they did not keep, and it says what `set_node_field` says); a
proposal stored as a candidate graph rather than mutations (a second model of a change beside
the patch); showing the net result only in the review screen (agents reading `get_proposal`
would still see history, and the stored draft would still grow).

What would change it: a need to see how a proposal was drafted, which the event log keeps
per write.
