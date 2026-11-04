# Agent answers link to the page that shows them

Question: an agent that drafts a proposal or reads a journey needs to hand the person a link
to review or open it. Where does the link come from, and how do the server's links stay in
step with the app's router?

Call: every MCP answer about a journey, route, node or proposal carries `url`, the absolute
address of its page: the deployment's public URL, which is already required configuration,
followed by the page's path. The paths of those pages are defined once in Rust and generated
into the app, whose router reads them, so a renamed page changes both. A write answers the
page of its result: the proposal's review for a write to a proposal, the journey or route for
an applied write. List rows of nodes carry no link, to keep rows within their byte budget;
`get_node` gives one.

Alternatives: let the agent build links from documented patterns (it must know the host,
and the patterns drift); a `url` on HTTP answers too (the app builds its own); a separate
setting for the link base (the public URL already is it); a check that compares the two
pattern tables rather than generating one from the other (two owners of one fact).

What would change it: a deployment served under a path prefix, or an app page that needs
state an address cannot hold.
