# Who signs in is read from the logins

**Question.** Screens sort users first and agents should share whoever signs in. Where does "this identity is a user" come from?

**Call.** From the logins, on each read: an identity holding an email that some login verified is a user's. It is served on its own read beside the deployment and as a flag on the agent's identity list, and it is never stored on the identity. A first sign-in by someone who already has an identity writes nothing, so it moves no revision. No screen reads the user set yet; the first one that does must refresh when someone signs in, with no reload, so it owns how that sign-in is announced.

**Alternatives.** A stored user flag written at sign-in (a second copy of the logins, and a write on the read path). A field on the deployment read (that read is the engine's input and moves only with the deployment revision).

**What would change it.** The first screen that shows the mark: it must show a first sign-in the moment it happens, which needs an announcement the sign-in makes.
