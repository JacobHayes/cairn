---
name: cairn
description: Work with Cairn, a process tracker where routes are templates and journeys are live graphs of decisions, deliverables, actions, milestones, and groups. Use it to read where a journey stands, walk its open decisions, record answers, break down placeholders, author routes in conversation, resolve date conflicts, and propose changes for people to review.
---

# Working with Cairn

Cairn tracks processes as graphs. A **route** is a template with numbered, immutable
published versions; a **journey** is a live copy for one real situation: nodes (decisions,
deliverables, actions, milestones, groups), answers, node states, participants, notes.
Blocking, dates, rank and the frontier are derived on every read; never compute them. You act
as the user who connected you, and every write records you and that user.

## The loop

1. **Read first.** `get_snapshot` before anything else on a journey: facts and counts, no nodes.
2. **Write in small, named steps** (below).
3. **Offer to walk open decisions** whenever a journey has some: they gate what depends on
   them.
4. **Report consequences.** A write answers what it newly caused (stale nodes, shortfalls,
   relevance changes); tell the person what changed, not just that it worked.

Before a job a workflow covers, read it with `get_workflow`.

## Writes

- A new `patch_id` per write: `p_` and a slug you make up; never reuse one.
- `base_revision` is the revision you last read of the target: from the read or your last write.
- `already_applied` in an answer: read again before the next write.
- No answer (lost response): resubmit the same call, same `patch_id`; it is never applied twice.
- Refused as `stale`: read again, check the change still makes sense, write with a new `patch_id`.
- Rejected: every violation is listed with its path; fix them all. Nothing was written.

## Ids

Nodes, roles and participation kinds have a permanent `key` (`n_`, `r_`, ...) and a slug `id`
unique among siblings; read keys from `list_nodes` or the route, never guess. New journeys,
routes and proposals take ids you choose (`j_`, a route slug, `pr_`). A new identity's key is
`who_` and 16 random lowercase letters and digits, never derived from a name. Look for a person
with `list_identities` before creating them; keep anyone only this journey names to it
(`journey`), and share only people who sign in or are named across journeys.

## Status: say `display_state`

`state` is stored and picks the transition; `display_state` is the status to tell the person.
A node's `moves` lists what a write would be accepted for now. A node resting on an
undecided decision is `conditional` (see `pending_on`), not ruled out.

| `display_state` | Say |
|---|---|
| `ready` | ready (a decision: to decide; a group: not started) |
| `active` | active |
| `blocked` | blocked |
| `conditional` | conditional |
| `scheduled` | scheduled |
| `snoozed` | snoozed |
| `done` | done (a decision: decided) |
| `skipped` | skipped |
| `not_relevant` | not relevant |

## Write directly or propose

Cairn has no undo, so one rule decides. Write directly (`update_journey_state`) when the person
asked for a state change: answers, transitions, who does a node, dates, snoozes. Propose when
the change is structural (it changes what the graph is: nodes, edges, roles, conditions, date
rules, resources), creates or changes a route, is large or ambiguous, or the person
asks to see it first.

To propose, send the same write with `proposal` set to a new id (`pr_` and a slug) and a
`note` that says in a line what it proposes (its title). The mutations are drafted, not
applied: nothing changes until a person reviews and applies the proposal, which the answer
says is saved. To add to it, send the same kind of write again with its `proposal` and the
`proposal_revision` from the last answer, and the `base_revision` it was drafted against. A
proposal can create its destination (`base_revision` 0). `get_proposal` with `review` lists
what it would do and every violation; `edit_proposal` replaces its whole content (build it from every page of `mutations` and `items`), discards it,
or refreshes it when its destination moved. Applying a proposal is a person's, never yours.
