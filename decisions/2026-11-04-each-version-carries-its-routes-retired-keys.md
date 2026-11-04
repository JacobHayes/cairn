# Each version carries its route's retired keys

Question: a route's next version is built from the latest one, by a proposal's mutations, an import, or a saved journey. How does a key a route once retired stay retired?

Call: every version carries each node, role and kind key its route ever retired. A patch that publishes the next version starts from the latest version's graph and its retired keys, and a mutation that removes a node, role or kind retires its key on the new version, so the keys a version leaves out are retired by publishing it. Adding a retired key is refused. An import that supplies a retired key is refused, and so is a save as route of a journey behind its route that would bring one back, each naming the key and what to do instead.

Alternatives: retire at open time (an import's matched keys would then be refused); keep retired keys on the route header (a version would no longer say, by itself, which keys it forbids).

What would change it: a store that keeps a route's retired keys outside its version graphs.
