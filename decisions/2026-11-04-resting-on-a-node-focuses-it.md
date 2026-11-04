# Resting on a node or a line focuses it as selecting does, on every graph

**Question.** What does focus look like on a graph, a proposal's layer included, and can hover give it without strobing?

**Call.** Selection traces on every graph, under a proposal's layer too, where the change marks and the trace's fade combine. A selected line keeps its two ends in focus and fades the rest. Resting the pointer on a node or line for the tooltip's delay applies the same focus until the pointer leaves, when it drops at once. The wait restarts on every move, as the tip's does, so the pointer has to be still. Unlike a tip there is no skip window, so travelling across cards never fades anything. While something is selected, resting shows only the tip: the selection is the focus the person chose.

**Alternatives.** A wait that survives movement within one card (a pointer travelling across a large group card would fade the graph while it is still moving); hover focus with the tip's skip window (crossing a dense graph would strobe); a longer delay of its own (a second timing to learn and tune); hover focus over a selection (the picture would change under the person's chosen focus); keeping the layer's picks for the rail alone (the reviewer loses the trace exactly where they check a change's reach).

**What would change it.** Reports that resting focus distracts while reading, which would call for a setting-free opt-in such as a modifier key.
