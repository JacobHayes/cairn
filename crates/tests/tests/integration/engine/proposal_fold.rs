//! A proposal holds its net draft (I6, C14): a change to something the proposal adds is folded
//! into that addition when it is saved, so the stored draft reads as what the proposal would do.
#![cfg(test)]

use std::fmt::Write;

use crate::engine::support;

use cairn_engine::testing::{Outcome, fold_outcomes};
use cairn_engine::{Records, Taken};
use cairn_schema::{Domain, Mutation, ViolationCode};

const ROUTE: &str = "{route: vendor-evaluation}";
const PROPOSAL: &str = "{proposal: {id: pr_grow, destination: {route: vendor-evaluation}}}";

/// A group with two children and an edge from the second to the first.
const FIRST: &str = "\
- op: open_draft\n  source: edit\n\
- op: add_node\n  node: {key: n_group, id: group, kind: group, title: Group, parent: n_setup}\n\
- op: add_node\n  node: {key: n_one, id: one, kind: action, title: One, parent: n_group}\n\
- op: add_node\n  node: {key: n_two, id: two, kind: action, title: Two, parent: n_group}\n\
- op: add_edge\n  edge: {node: n_two, requires: n_one}\n";

/// The first child renamed, the second moved under another group and given a resource.
const SECOND: &str = "\
- op: set_node_field\n  node: n_one\n  value: {title: Renamed one}\n\
- op: set_node_field\n  node: n_two\n  value: {parent: n_testing}\n\
- op: add_resource\n  node: n_two\n  resource: {key: a_two_tip, tip: Check the access first.}\n";

/// The first child removed, with the edge into it.
const THIRD: &str = "\
- op: remove_node\n  removal: {node: n_one, edges: [{node: n_two, requires: n_one}]}\n";

fn write(records: &Records, mutations: &str, first: bool) -> Records {
    let revision = records
        .revision(&Domain::Route("vendor-evaluation".parse().unwrap()))
        .get();
    if first {
        let held = support::draft(&format!(
            "title: Grow the setup\ndestination_revision: {revision}\nmutations:\n{mutations}"
        ));
        return support::propose(records, "pr_grow", "{route: vendor-evaluation}", &held);
    }
    let indented = mutations.lines().fold(String::new(), |mut all, line| {
        all.push_str("  ");
        all.push_str(line);
        all.push('\n');
        all
    });
    let operation = format!(
        "- op: extend_proposal\n  destination_revision: {revision}\n  mutations:\n{indented}"
    );
    let patch = support::patch_to(records, PROPOSAL, &operation);
    support::apply(records, &patch, &support::fixed_inputs())
        .unwrap_or_else(|rejection| panic!("{rejection:#?}"))
        .records()
        .clone()
}

fn held(records: &Records) -> &cairn_schema::ProposalDraft {
    &records.proposals[&"pr_grow".parse().unwrap()].draft
}

/// I6, C14: three writes to one proposal leave only what it adds, in its final form; the
/// removed child, its edge, and the renames are gone; it reviews clean and applies to the
/// route the three writes make as a direct patch.
#[test]
fn three_writes_leave_the_net_draft() {
    let records = support::seeded("vendor-evaluation");
    let proposed = write(
        &write(&write(&records, FIRST, true), SECOND, false),
        THIRD,
        false,
    );

    let mutations = held(&proposed).mutations.as_slice();
    let ops: Vec<String> = mutations
        .iter()
        .map(|mutation| match mutation {
            Mutation::OpenDraft { .. } => "open_draft".to_owned(),
            Mutation::AddNode { node } => format!(
                "add {} under {:?} with {} resources and {} requires",
                node.key,
                node.parent.as_ref().map(ToString::to_string),
                node.resources.len(),
                node.requires.len()
            ),
            other => format!("{other:?}"),
        })
        .collect();
    assert_eq!(
        ops,
        [
            "open_draft".to_owned(),
            r#"add n_group under Some("n_setup") with 0 resources and 0 requires"#.to_owned(),
            r#"add n_two under Some("n_testing") with 1 resources and 0 requires"#.to_owned(),
        ]
    );

    let destination = Domain::Route("vendor-evaluation".parse().unwrap());
    let shown = cairn_engine::preview(
        &proposed,
        &destination,
        held(&proposed),
        &support::fixed_inputs(),
        &support::derive_inputs_of(&proposed),
    );
    assert!(shown.violations.is_empty(), "{:#?}", shown.violations);

    let applied = support::apply_proposal(&proposed, "pr_grow").unwrap();
    let direct = support::accepted_to(
        &support::accepted_to(&support::accepted_to(&records, ROUTE, FIRST), ROUTE, SECOND),
        ROUTE,
        THIRD,
    );
    let draft_of = |records: &Records| {
        let mut graph = records
            .routes
            .values()
            .next()
            .unwrap()
            .draft
            .clone()
            .unwrap()
            .graph;
        // A key added and removed inside the proposal was never in the route, so the net
        // draft does not retire it.
        graph.retired_keys.nodes.remove(&support::key("n_one"));
        graph
    };
    assert_eq!(draft_of(applied.records()), draft_of(&direct));
}

/// A18: a removal of an added node that stays beside an edge it does not fold away is not
/// folded: the folded draft refuses what the unfolded one refused.
#[test]
fn a_removal_that_misses_an_edge_is_not_folded_away() {
    let records = support::seeded("vendor-evaluation");
    let proposed = write(
        &write(&records, FIRST, true),
        "- op: remove_node\n  removal: {node: n_one}\n",
        false,
    );
    let shown = cairn_engine::preview(
        &proposed,
        &Domain::Route("vendor-evaluation".parse().unwrap()),
        held(&proposed),
        &support::fixed_inputs(),
        &support::derive_inputs_of(&proposed),
    );
    assert!(
        shown
            .violations
            .iter()
            .any(|found| found.code == cairn_schema::ViolationCode::RemovalWidened),
        "{:#?}",
        shown.violations
    );
}

/// A draft that adds a node the destination already holds, then removes it, is still refused:
/// folding does not cancel an addition the destination would have refused.
#[test]
fn an_addition_the_destination_refuses_is_not_cancelled() {
    let records = support::seeded("vendor-evaluation");
    let draft = "\
- op: open_draft\n  source: edit\n\
- op: add_node\n  node: {key: n_setup, id: again, kind: action, title: Again}\n\
- op: remove_node\n  removal: {node: n_setup}\n";
    let proposed = write(&records, draft, true);
    let shown = cairn_engine::preview(
        &proposed,
        &Domain::Route("vendor-evaluation".parse().unwrap()),
        held(&proposed),
        &support::fixed_inputs(),
        &support::derive_inputs_of(&proposed),
    );
    assert!(
        shown
            .violations
            .iter()
            .any(|found| found.code == cairn_schema::ViolationCode::DuplicateKey),
        "{:#?}",
        shown.violations
    );
}

/// What `draft` makes of `destination` in `records`, as written and as saved.
fn outcomes_at(records: &Records, destination: &Domain, draft: &str) -> (Outcome, Outcome) {
    let parsed: Vec<Mutation> = cairn_schema::from_yaml(draft).unwrap();
    let (folded, _) = cairn_engine::fold(&parsed, &[], &Taken::of(records, destination));
    fold_outcomes(records, destination, &parsed, &folded)
}

/// The codes an outcome is refused with, none when it is accepted.
fn codes(outcome: Outcome) -> Vec<ViolationCode> {
    let mut codes: Vec<ViolationCode> = outcome
        .err()
        .unwrap_or_default()
        .into_iter()
        .map(|(code, _)| code)
        .collect();
    codes.dedup();
    codes
}

/// The codes `draft` is refused with, none when it is accepted: as written, and as saved.
fn refusals(
    records: &Records,
    journey: &str,
    draft: &str,
) -> (Vec<ViolationCode>, Vec<ViolationCode>) {
    let (written, saved) = outcomes_at(records, &Domain::Journey(journey.parse().unwrap()), draft);
    (codes(written), codes(saved))
}

/// What `draft` folds to against the journey `records` hold.
fn folded(records: &Records, draft: &str) -> Vec<Mutation> {
    let parsed: Vec<Mutation> = cairn_schema::from_yaml(draft).unwrap();
    let taken = Taken::of(records, &Domain::Journey(support::JOURNEY.parse().unwrap()));
    cairn_engine::fold(&parsed, &[], &taken).0
}

const SEED: &str = "- op: add_node\n  node: {key: n_seed, id: seed, kind: action, title: Seed}\n\
- op: add_node\n  node: {key: n_other, id: other, kind: action, title: Other}\n";

/// A key with a hyphen is one key: a group so named, removed without its child named, is
/// refused as it is unfolded.
#[test]
fn a_key_with_a_hyphen_is_found_whole() {
    let records = support::journey(SEED);
    let draft = "\
- op: add_node\n  node: {key: n_a-b, id: ab, kind: group, title: Group}\n\
- op: add_node\n  node: {key: n_c, id: c, kind: action, title: Child, parent: n_a-b}\n\
- op: remove_node\n  removal: {node: n_a-b}\n\
- op: set_node_field\n  node: n_c\n  value: {parent: null}\n";
    let (written, saved) = refusals(&records, support::JOURNEY, draft);
    assert!(
        written.contains(&ViolationCode::RemovalWidened),
        "{written:?}"
    );
    assert_eq!(saved, written);
}

/// A journey that takes no changes refuses a node added and removed again, so folding does
/// not leave only the status move that would let them through.
#[test]
fn an_archived_journey_still_refuses_what_is_cancelled() {
    let records = support::journey(SEED);
    let archived = support::accepted(&records, "- op: set_journey_status\n  status: archived\n");
    let draft = "\
- op: add_node\n  node: {key: n_x, id: x, kind: action, title: X}\n\
- op: remove_node\n  removal: {node: n_x}\n\
- op: set_journey_status\n  status: active\n";
    let (written, saved) = refusals(&archived, support::JOURNEY, draft);
    assert_eq!(written, [ViolationCode::ArchivedJourney]);
    assert_eq!(saved, written);
}

/// Once a status move reopens an archived journey, what follows it folds as usual.
#[test]
fn a_reopened_journey_folds_what_follows() {
    let records = support::journey(SEED);
    let archived = support::accepted(&records, "- op: set_journey_status\n  status: archived\n");
    let draft = "\
- op: set_journey_status\n  status: active\n\
- op: add_node\n  node: {key: n_x, id: x, kind: action, title: X}\n\
- op: remove_node\n  removal: {node: n_x}\n";
    let parsed: Vec<Mutation> = cairn_schema::from_yaml(draft).unwrap();
    let taken = Taken::of(
        &archived,
        &Domain::Journey(support::JOURNEY.parse().unwrap()),
    );
    let (folded, _) = cairn_engine::fold(&parsed, &[], &taken);
    assert_eq!(folded.len(), 1, "only the status move is left");
}

/// An insertion mints keys the draft cannot see: an addition under a key it minted is refused,
/// and a later removal of it does not cancel it.
#[test]
fn nothing_is_cancelled_after_an_insertion() {
    let before = support::with_route(support::finished("hiring-loop"), "security-review");
    let insert =
        "- op: insert_route\n  insertion: i_one\n  route: {route: security-review, version: 1}\n";
    let inserted = support::accepted_to(&before, "{journey: j_hiring}", insert);
    let minted = inserted.journeys[&"j_hiring".parse().unwrap()]
        .graph
        .nodes
        .values()
        .map(|node| node.key.clone())
        .find(|key| {
            !before.journeys[&"j_hiring".parse().unwrap()]
                .graph
                .nodes
                .as_map()
                .contains_key(key)
        })
        .unwrap();
    let draft = format!(
        "{insert}- op: add_node\n  node: {{key: {minted}, id: again, kind: action, title: Again}}\n\
- op: remove_node\n  removal: {{node: {minted}}}\n"
    );
    let (written, saved) = refusals(&before, "j_hiring", &draft);
    assert!(!written.is_empty(), "the minted key is taken");
    assert_eq!(saved, written);
}

/// An edge or a resource the draft adds to a node the destination holds is cancelled by its
/// removal, unless the destination held it already.
#[test]
fn an_edge_or_resource_added_to_a_held_node_is_cancelled_by_its_removal() {
    let records = support::journey(SEED);
    let draft = "\
- op: add_edge\n  edge: {node: n_other, requires: n_seed}\n\
- op: add_resource\n  node: n_seed\n  resource: {key: a_tip, tip: Tip}\n\
- op: edit_resource\n  node: n_seed\n  resource: {key: a_tip, tip: Better tip}\n\
- op: remove_resource\n  node: n_seed\n  resource: a_tip\n\
- op: remove_edge\n  edge: {node: n_other, requires: n_seed}\n";
    let parsed: Vec<Mutation> = cairn_schema::from_yaml(draft).unwrap();
    let taken = Taken::of(
        &records,
        &Domain::Journey(support::JOURNEY.parse().unwrap()),
    );
    let (folded, _) = cairn_engine::fold(&parsed, &[], &taken);
    assert!(folded.is_empty(), "{folded:?}");
}

/// The destination held the edge already, so the removal takes away what was there.
#[test]
fn an_edge_the_destination_held_is_not_cancelled() {
    let records = support::journey(&format!(
        "{SEED}- op: add_edge\n  edge: {{node: n_other, requires: n_seed}}\n"
    ));
    let draft = "\
- op: add_edge\n  edge: {node: n_other, requires: n_seed}\n\
- op: remove_edge\n  edge: {node: n_other, requires: n_seed}\n";
    let parsed: Vec<Mutation> = cairn_schema::from_yaml(draft).unwrap();
    let taken = Taken::of(
        &records,
        &Domain::Journey(support::JOURNEY.parse().unwrap()),
    );
    let (folded, _) = cairn_engine::fold(&parsed, &[], &taken);
    assert_eq!(folded.len(), 2);
}

/// A node the draft replaces whole holds what the replacement says, not what `taken` says of
/// it: an edge the replacement adds and a later pair of addition and removal of it are not
/// cancelled into leaving the edge in place.
#[test]
fn an_edge_of_a_replaced_node_is_not_cancelled() {
    let records = support::journey(SEED);
    let draft = "\
- op: replace_node\n  node: {key: n_other, id: other, kind: action, title: Other, requires: [n_seed]}\n\
- op: add_edge\n  edge: {node: n_other, requires: n_seed}\n\
- op: remove_edge\n  edge: {node: n_other, requires: n_seed}\n";
    let requires = |list: &[Mutation]| {
        let text = format!("  {}\n", cairn_schema::to_json(&list).unwrap());
        let patch = support::patch_to(
            &records,
            &format!("{{journey: {}}}", support::JOURNEY),
            &text,
        );
        let applied = support::apply(&records, &patch, &support::fixed_inputs()).unwrap();
        applied.records().journeys[&support::JOURNEY.parse().unwrap()]
            .graph
            .nodes
            .get(&support::key("n_other"))
            .unwrap()
            .requires
            .len()
    };
    let parsed: Vec<Mutation> = cairn_schema::from_yaml(draft).unwrap();
    let taken = Taken::of(
        &records,
        &Domain::Journey(support::JOURNEY.parse().unwrap()),
    );
    let (folded, _) = cairn_engine::fold(&parsed, &[], &taken);
    assert_eq!(requires(&parsed), 0);
    assert_eq!(requires(&folded), 0);
}

/// A lifecycle change the destination refuses changes nothing, so what follows is still
/// refused as before: status moves are not for a route, and a draft is not for a journey.
#[test]
fn a_refused_lifecycle_change_does_not_open_the_destination() {
    let records = support::seeded("vendor-evaluation");
    let route = Taken::of(
        &records,
        &Domain::Route("vendor-evaluation".parse().unwrap()),
    );
    let draft = "\
- op: set_journey_status\n  status: active\n\
- op: add_node\n  node: {key: n_x, id: x, kind: action, title: X}\n\
- op: remove_node\n  removal: {node: n_x}\n";
    let parsed: Vec<Mutation> = cairn_schema::from_yaml(draft).unwrap();
    let (folded, _) = cairn_engine::fold(&parsed, &[], &route);
    assert_eq!(folded.len(), 3, "a route without a draft refuses all three");

    let journey = support::journey(SEED);
    let archived = support::accepted(&journey, "- op: set_journey_status\n  status: archived\n");
    let draft = "\
- op: open_draft\n  source: edit\n\
- op: add_node\n  node: {key: n_x, id: x, kind: action, title: X}\n\
- op: remove_node\n  removal: {node: n_x}\n";
    let (written, saved) = refusals(&archived, support::JOURNEY, draft);
    assert!(
        written.contains(&ViolationCode::ArchivedJourney),
        "{written:?}"
    );
    assert_eq!(saved, written);
}

const WIRE: &str = "- op: add_edge\n  edge: {node: n_other, requires: n_seed}\n";
const UNWIRE: &str = "- op: remove_edge\n  edge: {node: n_other, requires: n_seed}\n";
const COMPLETE: &str = "- op: set_journey_status\n  status: completed\n";

/// The saved draft leaves the graph the written one does, or is refused for the same reasons.
fn assert_same_outcome(records: &Records, draft: &str) -> Outcome {
    let (written, saved) = outcomes_at(
        records,
        &Domain::Journey(support::JOURNEY.parse().unwrap()),
        draft,
    );
    assert_eq!(saved, written);
    written
}

/// A status move between two additions of one edge keeps the first addition in view: the
/// removal takes away the edge both added, and cancelling it against the second would leave
/// the first.
#[test]
fn an_edge_added_again_across_a_barrier_is_not_cancelled() {
    let records = support::journey(SEED);
    let draft = format!("{WIRE}{COMPLETE}{WIRE}{UNWIRE}");
    let graph = assert_same_outcome(&records, &draft).unwrap();
    assert!(
        graph
            .nodes
            .get(&support::key("n_other"))
            .unwrap()
            .requires
            .is_empty(),
        "the edge is gone"
    );
}

/// An edge added three times and removed once is gone, as written and as saved.
#[test]
fn an_edge_added_repeatedly_is_removed_whole() {
    let records = support::journey(SEED);
    let draft = format!("{WIRE}{WIRE}{WIRE}{UNWIRE}");
    let graph = assert_same_outcome(&records, &draft).unwrap();
    assert!(
        graph
            .nodes
            .get(&support::key("n_other"))
            .unwrap()
            .requires
            .is_empty()
    );
}

/// A resource added twice across a barrier is refused for its second addition, however a
/// removal follows: cancelling the second would hide the refusal.
#[test]
fn a_resource_added_again_across_a_barrier_keeps_its_refusal() {
    let records = support::journey(SEED);
    let add = "- op: add_resource\n  node: n_seed\n  resource: {key: a_tip, tip: Tip}\n";
    let drop = "- op: remove_resource\n  node: n_seed\n  resource: a_tip\n";
    let draft = format!("{add}{COMPLETE}{add}{drop}");
    let refused = codes(assert_same_outcome(&records, &draft));
    assert!(
        refused.contains(&ViolationCode::DuplicateKey),
        "{refused:?}"
    );
}

/// A resource added twice and then removed keeps the second addition's refusal: the removal
/// does not cancel the first addition and leave the second to succeed.
#[test]
fn a_resource_added_twice_and_removed_keeps_its_refusal() {
    let records = support::journey(SEED);
    let add = "- op: add_resource\n  node: n_seed\n  resource: {key: a_tip, tip: Tip}\n";
    let drop = "- op: remove_resource\n  node: n_seed\n  resource: a_tip\n";
    let refused = codes(assert_same_outcome(&records, &format!("{add}{add}{drop}")));
    assert!(
        refused.contains(&ViolationCode::DuplicateKey),
        "{refused:?}"
    );
}

/// A resource the node already holds, added again and then edited, keeps both refusals: the
/// edit is not folded into the refused addition.
#[test]
fn an_edit_to_a_resource_added_again_keeps_its_own_refusal() {
    let held = "- op: add_resource\n  node: n_seed\n  resource: {key: a_tip, tip: Tip}\n";
    let records = support::journey(&format!("{SEED}{held}"));
    let draft = format!(
        "{held}- op: add_resource\n  node: n_seed\n  resource: {{key: a_second, tip: Two}}\n\
- op: edit_resource\n  node: n_seed\n  resource: {{key: a_tip, message_draft: \"Hi {{{{answers.n_missing}}}}\"}}\n"
    );
    let refused = codes(assert_same_outcome(&records, &draft));
    assert!(
        refused.contains(&ViolationCode::DuplicateKey)
            && refused.contains(&ViolationCode::UnresolvedReference),
        "{refused:?}"
    );
}

/// An edge the node already requires, added again, is no new requirement: a node one short of
/// the limit still takes a new edge and drops it again without either being kept.
#[test]
fn an_edge_already_held_does_not_count_against_the_limit() {
    let limit = cairn_schema::limits::EDGE_COUNT_PER_NODE_MAX;
    let mut seed = String::from(
        "- op: add_node\n  node: {key: n_top, id: top, kind: action, title: Top}\n\
- op: add_node\n  node: {key: n_a, id: a, kind: action, title: A}\n",
    );
    for at in 1..limit {
        writeln!(
            seed,
            "- op: add_node\n  node: {{key: n_r{at}, id: r{at}, kind: action, title: R}}\n\
- op: add_edge\n  edge: {{node: n_top, requires: n_r{at}}}"
        )
        .unwrap();
    }
    let records = support::journey(&seed);
    let draft = "\
- op: add_edge\n  edge: {node: n_top, requires: n_r1}\n\
- op: add_edge\n  edge: {node: n_top, requires: n_a}\n\
- op: remove_edge\n  edge: {node: n_top, requires: n_a}\n";
    let left = folded(&records, draft);
    assert_eq!(
        left.len(),
        1,
        "only the repeat of a held edge is left: {left:?}"
    );
    assert_same_outcome(&records, draft).unwrap();
}

/// Cancellations that wait on each other finish in one save: a role's removal waits for the
/// node that names it, which is itself cancelled, and folding what is folded changes nothing.
#[test]
fn a_chain_of_cancellations_finishes_in_one_fold() {
    let records = support::journey(SEED);
    let draft = "\
- op: add_role\n  role: {key: r_a, id: a}\n\
- op: remove_role\n  role: r_a\n\
- op: add_node\n  node: {key: n_x, id: x, kind: action, title: X, participations: {k_owner: r_a}}\n\
- op: remove_node\n  removal: {node: n_x, participations: [{node: n_x, kind: k_owner}]}\n\
- op: add_node\n  node: {key: n_y, id: y, kind: action, title: Y, requires: [n_x]}\n\
- op: remove_node\n  removal: {node: n_y, edges: [{node: n_y, requires: n_x}]}\n";
    let first = folded(&records, draft);
    assert!(first.is_empty(), "{first:?}");
    assert_same_outcome(&records, draft).unwrap();
}

/// A destination whose id was deleted refuses a create, so the nodes added after it meet the
/// refusals of a destination that is not there.
#[test]
fn a_create_of_a_deleted_destination_changes_nothing() {
    let mut records = Records::default();
    records.deleted.insert(
        cairn_schema::DeletedId::Journey("j_gone".parse().unwrap()),
        "2026-10-05T12:00:00Z".parse().unwrap(),
    );
    let draft = "\
- op: create_journey\n  name: Again\n\
- op: add_node\n  node: {key: n_x, id: x, kind: action, title: X}\n\
- op: remove_node\n  removal: {node: n_x}\n";
    let (written, saved) = refusals(&records, "j_gone", draft);
    assert!(written.contains(&ViolationCode::DeletedId), "{written:?}");
    assert_eq!(saved, written);
}

/// A draft is opened from a published version that is loaded; one that is not is refused,
/// and what follows is refused with it.
#[test]
fn an_open_of_a_version_that_is_not_loaded_changes_nothing() {
    let mut records = support::seeded("vendor-evaluation");
    records.versions.clear();
    let draft = "\
- op: open_draft\n  source: edit\n\
- op: add_node\n  node: {key: n_x, id: x, kind: action, title: X}\n\
- op: remove_node\n  removal: {node: n_x}\n";
    let route = Domain::Route("vendor-evaluation".parse().unwrap());
    let (written, saved) = outcomes_at(&records, &route, draft);
    assert!(
        codes(written.clone()).contains(&ViolationCode::TargetMissing),
        "{written:?}"
    );
    assert_eq!(saved, written);
}

/// A key the draft adds, removes and adds again in one list is refused for the retired key: the
/// refusal stays.
#[test]
fn a_key_added_removed_and_added_again_keeps_its_refusal() {
    let records = support::journey(SEED);
    let add = "- op: add_node\n  node: {key: n_x, id: x, kind: action, title: X}\n";
    let remove = "- op: remove_node\n  removal: {node: n_x}\n";
    let (written, saved) = refusals(&records, support::JOURNEY, &format!("{add}{remove}{add}"));
    assert!(
        !written.is_empty(),
        "the retired key is refused in one list"
    );
    assert_eq!(saved, written);
}

/// A key quoted in a description is not a reference: a role it names is removed with its
/// addition, and a key that merely begins with another's is a different key.
#[test]
fn text_and_longer_keys_are_not_references() {
    let records = support::journey(SEED);
    let draft = "\
- op: add_role\n  role: {key: r_q, id: q}\n\
- op: add_node\n  node: {key: n_x, id: x, kind: action, title: X, description: See r_q and n_seed-y}\n\
- op: remove_role\n  role: r_q\n";
    let left = folded(&records, draft);
    assert_eq!(left.len(), 1, "{left:?}");
    assert_same_outcome(&records, draft).unwrap();
    let longer = "\
- op: add_node\n  node: {key: n_a, id: a, kind: action, title: A}\n\
- op: add_node\n  node: {key: n_a-b, id: ab, kind: action, title: AB}\n\
- op: remove_node\n  removal: {node: n_a}\n";
    let left = folded(&records, longer);
    assert_eq!(left.len(), 1, "only n_a-b stays: {left:?}");
}

/// The node, role and kind keys the mutation written as `yaml` names, as the fold reads them.
fn named(yaml: &str) -> [Vec<String>; 3] {
    let mutation: Mutation = cairn_schema::from_yaml(yaml).unwrap();
    let named = mutation.names();
    [
        named.nodes.iter().map(ToString::to_string).collect(),
        named.roles.iter().map(ToString::to_string).collect(),
        named.kinds.iter().map(ToString::to_string).collect(),
    ]
}

/// A mutation names what the graph's reference walk finds in it, and what its operation
/// addresses: a placeholder and a participation's role and kind count, a title that quotes a
/// key does not.
#[test]
fn a_mutation_names_the_keys_it_references() {
    let node = "\
op: add_node\nnode:\n  key: n_a\n  id: a\n  kind: action\n  title: Quotes n_zzz\n  parent: n_g\n  requires: [n_b]\n  \
participations: {k_owner: r_o, k_other: r_p}\n  \
resources: [{key: a_m, message_draft: \"{{roles.r_m.name}} {{answers.n_d}}\"}]\n";
    assert_eq!(
        named(node),
        [
            vec!["n_a", "n_b", "n_d", "n_g"],
            vec!["r_m", "r_o", "r_p"],
            vec!["k_other", "k_owner"]
        ]
    );
    assert_eq!(
        named("op: set_node_field\nnode: n_a\nvalue: {title: Quotes n_zzz}\n"),
        [vec!["n_a"], vec![], vec![]]
    );
    let removal = "op: remove_node\nremoval:\n  node: n_a\n  descendants: [n_b]\n  \
edges: [{node: n_c, requires: n_a}]\n  participations: [{node: n_a, kind: k_owner}]\n";
    assert_eq!(
        named(removal),
        [vec!["n_a", "n_b", "n_c"], vec![], vec!["k_owner"]]
    );
    let insertion = "op: insert_route\ninsertion: i_one\nroute: {route: security-review, version: 1}\n\
parent: n_p\nomit: [n_o]\nroles: {r_x: {existing: r_y}}\n\
edges: [{node: {route: n_e}, requires: {host: n_h}}]\n";
    assert_eq!(
        named(insertion),
        [vec!["n_e", "n_h", "n_o", "n_p"], vec!["r_x", "r_y"], vec![]]
    );
}

/// What translating a node's references finds, collected by the translator.
#[derive(Default)]
struct Collector(cairn_schema::Named);

impl cairn_schema::MapReferences<cairn_schema::KeyRefs, cairn_schema::KeyRefs> for Collector {
    fn node(
        &mut self,
        node: &cairn_schema::NodeKey,
        _: Option<cairn_schema::NodeField>,
    ) -> Option<cairn_schema::NodeKey> {
        self.0.nodes.insert(node.clone());
        Some(node.clone())
    }
    fn role(
        &mut self,
        role: &cairn_schema::RoleKey,
        _: Option<cairn_schema::NodeField>,
    ) -> Option<cairn_schema::RoleKey> {
        self.0.roles.insert(role.clone());
        Some(role.clone())
    }
    fn kind(&mut self, kind: &cairn_schema::KindKey) -> Option<cairn_schema::KindKey> {
        self.0.kinds.insert(kind.clone());
        Some(kind.clone())
    }
    fn own_key(&mut self, key: &cairn_schema::NodeKey) -> cairn_schema::NodeKey {
        self.0.nodes.insert(key.clone());
        key.clone()
    }
    fn resource_key(&mut self, key: &cairn_schema::AttachmentKey) -> cairn_schema::AttachmentKey {
        key.clone()
    }
    fn draft_too_long(&mut self, _: &cairn_schema::AttachmentKey, _: usize) {}
    fn kinds_collapsed(&mut self, _: &cairn_schema::KindKey) {}
}

/// The in-place walk that finds what a node names visits every place the graph's translation
/// of references does, for nodes that carry each kind of reference.
#[test]
fn the_names_of_a_node_are_the_ones_its_references_translate() {
    let nodes = [
        "key: n_a\nid: a\nkind: action\ntitle: A\nparent: n_g\nrequires: [n_b, n_c]\n\
relevant_when: {equals: {decision: n_d, value: true}}\n\
due_by: {before: [n_e, n_f], offset: 2}\nnot_before: {after: n_h}\n\
participations: {k_owner: r_o}\n\
resources: [{key: a_m, message_draft: \"{{roles.r_m.name}} {{answers.n_i}}\"}]\n",
        "key: n_who\nid: who\nkind: decision\ntitle: Who\nprompt: Who?\nanswer_type: identity\nfills_role: r_f\n",
        "key: n_when\nid: when\nkind: decision\ntitle: When\nprompt: When?\nanswer_type: date\nfeeds_milestone: n_ms\n",
        "key: n_days\nid: days\nkind: decision\ntitle: Days\nprompt: Days?\nanswer_type: days\nfeeds_estimate: n_est\n",
    ];
    for yaml in nodes {
        let node = support::node(yaml);
        let mut found = Collector::default();
        let _ = node.map_references(&mut found);
        let mut named = cairn_schema::Named::default();
        named.add_node(&node);
        assert_eq!(named, found.0, "{yaml}");
        assert!(named.nodes.len() > 1 || !named.roles.is_empty(), "{yaml}");
    }
}
