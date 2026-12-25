---
description: Author or revise a route (a process template) in conversation, as proposals that a person reviews and applies, each applied proposal publishing the route's next version.
---

# Author a route in conversation

A route is a header and numbered versions that never change; a change to its structure is
the next version. Conversation is the expected way to author one: you propose, the person
reviews on the canvas, and applying the proposal publishes the next version.

1. **Find or start the route.** `list_routes` shows the routes and their open proposals.
   For a new route, choose a slug for it; the proposal in step 3 creates it. `get_route`
   reads the latest version (or another `version`) with its roles, participation kinds, and a
   page of nodes.
2. **Ask before you propose.** Learn the stages of the process, who takes part (roles such as
   an owner or a reviewer), what has to be decided up front, and which dates matter. Model:
   - questions as decisions (with an answer type and, for choices, the choices);
   - work as deliverables (an output) and actions (a step), grouped into groups (a stage
     is a group that `requires` the milestone it waits for and is `due_by` the one it ends at; skip a milestone to drop the dates it sets);
   - points in time as milestones;
   - people as roles: a route names roles, not people: each journey fills them. Name a shared
     person directly only when every journey from this route involves that same person;
   - "only if" as a condition on a decision's answer;
   - "after" as an edge (`requires`), and dates as date rules (`due_by`, `not_before`);
   - another route that this process reuses as an empty group with `includes` naming that route
     (the group keeps its own `relevant_when` condition, `requires` edges, date rules, and
     participations, and holds no children of its own; each journey started from this route
     copies the included route's latest published version under that group);
   - work each journey must break down when no route describes it as a `placeholder`;
   - how long work takes, when each journey settles it, as a `days` decision that
     `feeds_estimate` the work (never a text decision copied by hand);
   - guidance that differs by answer as one labelled paragraph per answer in the node's
     description (for example `**Short review:** ... **Full review:** ...`), not as separate
     nodes per answer: splitting a node by answer leaves its notes and links behind if the
     answer changes;
   - guidance shared by several nodes in one place (on the group that holds them all when there
     is one, otherwise as a `reference` link to a single document), rather than copying the
     same long tip onto every node (a checklist item can refer to it by name).
3. **Propose it on the route.** `apply_patch` to `{"route": "<route>"}` with
   `proposal` (a new `pr_` id) and a `note` titling it, at the route's current `base_revision`
   (0 for a new route). A new route starts with `create_route` (its name and description); an
   existing route starts at once with the changes. Then the `add_role`, `add_participation_kind`,
   `add_node`, and `add_edge` mutations in order (parents before children). Draft a large route
   a stage per write, each naming the proposal: a refused write costs only its own part. Give
   every node a `key` (`n_` and a slug) and an `id` (a slug unique among its siblings). Add more
   later with the same call, naming the `proposal` and its `proposal_revision`.
4. **Check it.** `get_proposal` with `review` lists every violation the new version would have
   (a cycle, an unknown reference, a date rule that contradicts another). Fix them by writing
   the corrections to the proposal (a change to a node it adds is folded into that node);
   `edit_proposal` with `replace` only for a rewrite.
   A node counts toward the end of the route when the final milestone needs it, directly
   or through the stage it sits in: it then holds the final date back and is ranked by what
   rides on the end. A node nothing needs is fine for reference or for work on its own
   timeline; it adds no wait for the end of the route, and ranks by its own weight and
   dates (what it needs itself still holds it). Make the final milestone require a node only
   if finishing should wait for it.
   Try key answer combinations with `get_proposal` using `answers` (and `start` when a fixed
   start date matters) to verify which nodes become ready, conditional, or not relevant and
   whether deadlines bind as intended.
5. **Hand it over.** Tell the person what the proposal adds and ask them to review and
   apply it; applying it publishes the next version.

A route file can also be imported with `import_route` (YAML), which proposes the changes from
the latest version, and any version exported with `export_route`.
