# Who signs in is read from the logins

**Question.** Screens sort users first and agents should share whoever signs in. Where does "this identity is a user" come from?

**Call.** From the logins, on each read: an identity holding an email that some login verified is a user's. It is served on its own read beside the deployment and as a flag on the agent's identity list, and it is never stored on the identity. When a brand-new user signs in or signs in matching a journey-only identity, arrival writes a deployment patch, which already moves the deployment revision and refreshes open tabs. A first sign-in whose email already belongs to a shared identity writes nothing, so clients refresh the user set on deployment ticks, on window focus, and when the identities screen mounts, without adding a dedicated event stream tick.

**Alternatives.** A stored user flag written at sign-in (a second copy of the logins, and a write on the read path). A field on the deployment read (that read is the engine's input and moves only with the deployment revision). A dedicated event stream tick for first sign-in on an existing shared identity (extra stream plumbing for a single quiet edge case).

**What would change it.** A requirement that another open tab highlight a brand-new sign-in for an already-shared identity without window focus or a deployment change.
