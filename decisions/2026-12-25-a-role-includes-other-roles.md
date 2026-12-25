# A multi-valued role includes other roles one level deep

## Question

How should a route express a named audience that combines existing roles plus optional extra people per journey (for example, a hiring team that always includes the interview panel and the hiring manager), without asking users to re-enter the same people in a second decision or introducing recursive role graphs?

## Call

A multi-valued role may declare `includes`, a bounded set of other roles in the same graph. Its effective members are computed in two passes: pass 1 resolves every role's own members (from its filling decision while in effect, else its direct fill, through identity aliases); pass 2 unions each role's own members with the own members of every role it includes. Because participation, `"mine"`, message drafts, and membership-loss all read through effective role members, every downstream feature updates live when an included role changes.

Inclusion is strictly one level deep:
- Only a multi-valued role may have non-empty `includes`.
- A role cannot include itself.
- An included role cannot have non-empty `includes` of its own.

When inserting or expanding an included route into a host graph, default role mapping switches a role to a fresh minted role whenever mapping it onto a host role of the same id would produce a nested include (either an incoming included role landing on a host role with non-empty `includes`, or an incoming including role landing on a host role that is already included).

## Alternatives

- **Arbitrary-depth transitive includes with cycle detection.** Adds transitive closure, cycle diagnostics, and harder-to-explain membership provenance for little practical gain; real process audiences combine leaf roles into one group role.
- **Unioned multi-valued participations on nodes.** Would break the rule that a node's participation replaces inherited ones at the nearest declaring level, and would force authors to repeat the same list of roles on every node instead of naming the audience once.

## What would change it

If real routes routinely need three-tier role hierarchies (for example, a department role including a team role that includes sub-roles), relaxing the one-level rule to a bounded DAG with cycle checks would be straightforward on top of the same `includes` field.
