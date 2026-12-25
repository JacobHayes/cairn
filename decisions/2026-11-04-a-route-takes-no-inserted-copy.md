# A route takes no inserted copy of another route

Question: should a route accept another route's nodes inserted as a copy?

Call: no. Insertion copies a route version into a journey, which owns the copy from then on.
A copy inside a route is a template holding a second template's nodes: it goes stale silently
when the other route publishes, and nothing records whether it was edited since, so nobody
can tell whether to refresh it.

Alternatives: keeping it for "copy and adapt" (an author who wants a variant publishes a
version of the other route, or adds its own nodes); keeping it and recording the source
version on each copy (the pointer says where it came from, not whether it still matches).

What would change it: real routes that need a structural variant of another route that
cannot be published as that route's own version. A route that wants to reuse another route as a
live template does so by setting `includes` on an empty group instead.
