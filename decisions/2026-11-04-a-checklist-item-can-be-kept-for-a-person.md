# A checklist item can be kept for a person

Question: how does a route ask for a sign-off that an agent acting for a user cannot give?

Call: a checklist item may be marked `by_person`. An agent's tick of it is refused, whether sent directly or drafted into a proposal that a person later applies, because the event records the proposal's agent as the actor. An agent's `complete_anyway` past it while it is unticked is also refused. Anyone may untick it. Marking an item this way in a journey removes its tick in the same write, so every tick on such an item is a person's. The sign-off is the tick, so it is evidence like any other, held by the ticked-checklist guard; nothing new is stored.

Alternatives: a separate `requires_approval` guard with its own approval record and an optional approver role (a second kind of evidence and screen for what a tick already is; tying it to a role is access control, a non-goal); an informational approver participation kind (it names who should approve but stops no one); recording who ticked on the tick and showing it (it shows an agent's tick but does not prevent it).

What would change it: approvals that need several named people, or a deployment with access control, either of which would make an approval a record with identities of its own.
