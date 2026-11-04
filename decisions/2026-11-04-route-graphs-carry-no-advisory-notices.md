# Route graphs carry no advisory notices

Question: should Cairn flag route nodes that nothing links to the final milestone (no
dependency, containment, condition or date rule chain either way), and if so, how does an
author dismiss a flag they disagree with?

Call: no. Cairn has one kind of finding on a graph, the violation, which blocks. A node
nothing links to the final milestone is a legitimate shape: reference material kept for the
reader, work on its own timeline, or a date decision that only serves as a deadline for other
work. In a journey such a node adds no wait for the end and ranks by its own weight and dates
(what it needs itself still holds it), so a forgotten edge still shows up early, the first
time anyone looks at what is next. On the canvas it is a card with no lines.
The author guidance says what wiring a node to the final milestone does: it holds the final date back and ranks the node by what rides on the end. It also
says what that costs: finishing then waits for the node.

A deadline that can never bind, such as a date rule later than one the work already meets
through what requires it, gets no flag either. The earlier deadline wins, which is the
intended rule, and the node's due date already names the chain that sets it. A rule that is
looser than another breaks nothing.

Alternatives:
- Keep the notice and redefine "linked" as any chain in either direction, so a date decision
  that only bounds anchored work stops being flagged. That still flags reference nodes and
  independent work, which are the cases authors object to.
- Add dismissal with a reason, stored on the route node. That needs a new node field carried
  through proposals, publish, export and import, insertion and save-as-route, a control on
  three screens, and a rule for what a journey does with it, all to keep a finding that is
  usually a false positive.
- Flag deadlines that can never bind. On a route this depends on answers not yet given, so
  it could rarely be computed. On a journey it describes a rule working as intended.

What would change it: authors or agents publishing routes whose journeys repeatedly miss
work because an edge was forgotten. The better answer then is a route review that shows
what is ready from the start under chosen answers, not a standing flag.
