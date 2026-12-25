# A person is shared or kept to one journey

**Question.** Identities mix the people who sign in, people named across journeys, and people who matter to one journey only, so every picker and the identities page list everyone. How are they told apart?

**Call.**
- An identity has one optional property, the journey it is kept to, in the existing identities table. Without it the identity is shared, as every identity was before. The rules for who may name a kept identity, sharing, merging and deletion are in the product requirements.
- Whether an identity is a user is not stored. It is read from the logins: an identity a sign-in's verified email holds is that user's.
- The identities table has no index on the journey: every read loads the whole deployment, and no query filters by it. One is added with the first query that needs it.
- Existing identities stay shared. Nothing guesses which ones belong to one journey.
- A kept identity may hold emails, and if its person signs in, arrival shares that identity through an ordinary deployment patch so a user is never trapped in one journey. The service refuses edits that keep a signed-in user's identity to a journey, keeping the engine free of login data.
- The scope is checked on the result of a patch, not step by step, at every place a graph names a person, the identity values conditions compare included. At commit, a patch that writes a person kept to a journey is held to that journey's revision as loaded, and a keep, a delete and the removal of a deleted journey's people are each held to nothing else naming the people they end with.

**Alternatives.** People stored inside the journey, as journey records (two stores and two resolution paths; sharing someone would move a record between domains). Scope worked out from references, where shared means named by a route or by two journeys (a colleague named once would vanish from other journeys' pickers until someone found them another way). A stored user flag (a second copy of what the logins already say, written on a read path). Guessing scope for existing identities from their references (it would hide colleagues who are named once).

**What would change it.** A need for people visible to a set of journeys smaller than all of them, which would argue for groups of journeys rather than a second scope.
