# Inline resolution sends the rejected edit and the chosen move as one patch

Question: a date edit rejected for a contradictory chain offers moves that each give the chain the days it lacks. Does choosing one send the move alone or with the edit? Also, how does a milestone a decision feeds unpin, and how is a link made a deliverable's artifact?

Call: choosing a move sends one patch, the rejected patch's mutations followed by the move, on the current revision, so the edit is kept and the chain gets its days; a shortfall in derived state, with no rejected edit, sends the move alone. Unpinning a milestone a decision feeds reopens that decision. A link is a node's artifact by its type, which the Edit form's type picker sets; there is no one-click toggle, because an artifact link stores only its address, so a button could not give back the type it replaced.

Alternatives: the move alone (it resolves a chain that was never stored); a direct unpin of a fed milestone (the engine refuses it); a one-click toggle that writes a reference back (it turns a conversation into a reference); a separate designation flag (the link's type already says it).

What would change it: a resolution that takes several mutations, or a link that must keep its earlier type when it stops being the artifact, which would need a stored field.
