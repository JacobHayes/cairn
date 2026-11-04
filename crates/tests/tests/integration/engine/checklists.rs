//! A1a, A16, D3, D4, G5, I6, I7, J3: checklists, on the product launch with its hardening action given
//! three items. Completion is refused once per unticked item, accepted when the ticks ride in
//! the same patch, stale when an item is unticked or added afterwards, and a tick goes with its
//! item when an edit or an upgrade drops the item. An item kept for a person is ticked only by
//! one: an agent's tick is refused, drafted into a proposal or not, and so is its completing
//! anyway past the item.
#![cfg(test)]

use crate::engine::support;

use std::collections::BTreeSet;

use cairn_engine::{Applied, ApplyInputs, DerivedJourney, Records};
use cairn_schema::{
    ChecklistCount, GraphKey, GuardFailure, Lineage, ListQuery, RecordKey, Rejection, RouteFile,
    SequentialKeys, StaleReason, Violation, ViolationCode, Write, from_yaml,
};
use support::key;

const LAUNCH: &str = "j_launch";
const HARDENING: &str = "n_hardening";
const ANYWAY: &str = "- op: transition\n  node: n_hardening\n  transition: {complete_anyway: {reason: The rest are not needed.}}\n";
const DONE: &str = "- op: transition\n  node: n_hardening\n  transition: complete\n";
const TITLE: &str = "  title: Hardening pass\n";
const ITEMS: &str = "  requires_checklist: true\n  checklist:\n  - {id: rollback, title: Rollback plan}\n  - {id: load, title: Load test}\n  - {id: docs, title: Runbook updated}\n";

fn tick(item: &str, ticked: bool) -> String {
    format!("- op: set_ticked\n  node: {HARDENING}\n  item: {item}\n  ticked: {ticked}\n")
}

fn ticks(items: &[&str]) -> String {
    items.iter().map(|item| tick(item, true)).collect()
}

fn failure(item: &str) -> GuardFailure {
    GuardFailure::Unticked(item.parse().unwrap())
}

/// The product launch's route file text with `extra` fields after the hardening action's title.
fn route_text(extra: &str) -> String {
    let path = support::fixtures_root().join("product-launch/route.yaml");
    let text = std::fs::read_to_string(path).unwrap();
    assert!(text.contains(TITLE));
    text.replace(TITLE, &format!("{TITLE}{extra}"))
}

fn graph_of(text: &str) -> cairn_schema::Graph {
    let file: RouteFile = from_yaml(text).unwrap();
    cairn_engine::from_file(&file, &mut SequentialKeys::default())
        .unwrap_or_else(|violations| panic!("{violations:#?}"))
        .into_document()
}

/// The product launch's scenario run over the route with `extra` on the hardening action,
/// through step `steps`.
fn launch_after(extra: &str, steps: usize) -> Records {
    let mut records = support::seeded("product-launch");
    let lineage = Lineage {
        route: "product-launch".parse().unwrap(),
        version: cairn_schema::VersionNumber::FIRST,
    };
    records.versions.get_mut(&lineage).unwrap().graph = graph_of(&route_text(extra));
    for step in support::scenario("product-launch")
        .steps
        .as_slice()
        .iter()
        .take(steps)
    {
        records = support::step(&records, step).records().clone();
    }
    records
}

fn patch(records: &Records, mutations: &str) -> Result<Applied, Rejection> {
    let patch = support::patch_to(records, &format!("{{journey: {LAUNCH}}}"), mutations);
    support::apply(records, &patch, &support::fixed_inputs())
}

fn accepted(records: &Records, mutations: &str) -> Records {
    support::accepted_on(records, LAUNCH, mutations)
}

fn refusals(records: &Records, mutations: &str) -> Vec<Violation> {
    match patch(records, mutations) {
        Err(Rejection::Invalid { violations }) => violations.as_slice().to_vec(),
        other => panic!("expected a refusal: {other:#?}"),
    }
}

fn violation_codes(found: &[Violation]) -> Vec<ViolationCode> {
    found.iter().map(|violation| violation.code).collect()
}

/// Features finished, and the hardening action's one guard is its checklist.
fn ready(extra: &str) -> Records {
    accepted(
        &launch_after(extra, 3),
        "- op: transition\n  node: n_features\n  transition: complete\n",
    )
}

fn stale(records: &Records) -> BTreeSet<StaleReason> {
    let graph = support::journey_graph(records, LAUNCH);
    support::derived(records, LAUNCH).stale(&graph, &key(HARDENING))
}

/// The count on the node's derived values and on its row in the node list, which must agree.
fn count(records: &Records) -> Option<ChecklistCount> {
    let graph = support::journey_graph(records, LAUNCH);
    let derived = support::derived(records, LAUNCH);
    let on_node = derived
        .node_derived(&graph, &key(HARDENING))
        .checklist_count;
    let on_row = DerivedJourney::new(&graph, &derived)
        .list(&ListQuery::default(), &BTreeSet::new())
        .unwrap()
        .rows
        .into_iter()
        .find(|row| row.key == key(HARDENING))
        .unwrap()
        .checklist_count;
    assert_eq!(on_node, on_row);
    on_node
}

fn ticked(records: &Records) -> BTreeSet<String> {
    records.journeys[&LAUNCH.parse().unwrap()]
        .graph
        .state
        .ticks
        .get(&key(HARDENING))
        .into_iter()
        .flatten()
        .map(ToString::to_string)
        .collect()
}

fn items(names: &[&str]) -> BTreeSet<String> {
    names.iter().map(ToString::to_string).collect()
}

/// The writes of the first event of the patch that removed a tick of the node.
fn removed_ticks(applied: &Applied) -> BTreeSet<String> {
    applied
        .events()
        .iter()
        .flat_map(|event| &event.delta)
        .filter_map(|write| match write {
            Write::Remove(RecordKey::InGraph {
                key: GraphKey::Tick { item, .. },
                ..
            }) => Some(item.to_string()),
            _ => None,
        })
        .collect()
}

/// D3, D4, G5: refused once per unticked item, accepted with the ticks in the same patch,
/// stale naming an item unticked afterwards, and reopening keeps the ticks.
#[test]
fn completion_needs_every_item_ticked_and_an_untick_makes_it_stale() {
    let records = ready(ITEMS);
    assert_eq!(
        count(&records),
        Some(ChecklistCount {
            ticked: 0,
            total: 3
        })
    );

    let found = refusals(&records, DONE);
    assert_eq!(violation_codes(&found), [ViolationCode::GuardFailed; 3]);
    let failures: BTreeSet<_> = found.iter().flat_map(|v| v.failures.clone()).collect();
    assert_eq!(
        failures,
        BTreeSet::from([failure("rollback"), failure("load"), failure("docs")])
    );

    let found = refusals(&records, &format!("{}{DONE}", ticks(&["rollback", "load"])));
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].failures, BTreeSet::from([failure("docs")]));

    let done = accepted(
        &records,
        &format!("{}{DONE}", ticks(&["rollback", "load", "docs"])),
    );
    assert_eq!(
        count(&done),
        Some(ChecklistCount {
            ticked: 3,
            total: 3
        })
    );
    assert!(stale(&done).is_empty());

    let unticked = accepted(&done, &tick("load", false));
    assert_eq!(
        stale(&unticked),
        BTreeSet::from([StaleReason::from(failure("load"))])
    );
    assert_eq!(
        count(&unticked),
        Some(ChecklistCount {
            ticked: 2,
            total: 3
        })
    );
    let derived = support::derived(&unticked, LAUNCH);
    assert_eq!(
        derived.display_state(&support::journey_graph(&unticked, LAUNCH), &key(HARDENING)),
        cairn_schema::DisplayState::Done
    );

    let reopened = accepted(
        &unticked,
        "- op: transition\n  node: n_hardening\n  transition: reopen\n",
    );
    assert_eq!(ticked(&reopened), items(&["rollback", "docs"]));
    assert!(stale(&reopened).is_empty());
}

/// D4, G5: a bypass records the items that were unticked, so an item added later is a
/// distinct failure and the node goes stale naming it alone.
#[test]
fn a_bypass_records_the_items_and_an_added_item_is_stale() {
    let records = ready(ITEMS);
    let bypassed = accepted(&records, &format!("{}{ANYWAY}", tick("rollback", true)));
    assert!(stale(&bypassed).is_empty());
    let recorded = bypassed.journeys[&LAUNCH.parse().unwrap()]
        .graph
        .state
        .overrides
        .get(&key(HARDENING))
        .and_then(|overrides| overrides.bypass.clone())
        .unwrap();
    assert_eq!(
        recorded.failures,
        BTreeSet::from([failure("load"), failure("docs")])
    );

    let upgraded = accepted(
        &bypassed,
        "- op: set_node_field\n  node: n_hardening\n  value: {checklist: [{id: rollback, title: Rollback plan}, {id: load, title: Load test}, {id: docs, title: Runbook updated}, {id: signoff, title: Sign-off}]}\n",
    );
    assert_eq!(
        stale(&upgraded),
        BTreeSet::from([StaleReason::from(failure("signoff"))])
    );
    assert_eq!(
        count(&upgraded),
        Some(ChecklistCount {
            ticked: 1,
            total: 4
        })
    );
}

/// G5: a bypass covers the items unticked when it was recorded. Removing an item removes its
/// failure from the bypass, so a new item under the same id is not covered by the old bypass.
#[test]
fn a_removed_item_leaves_the_bypass_and_a_new_item_under_its_id_is_stale() {
    let bypassed = accepted(
        &ready(ITEMS),
        &format!("{}{ANYWAY}", tick("rollback", true)),
    );
    let list = |ids: &[&str]| {
        let items: Vec<String> = ids
            .iter()
            .map(|id| format!("{{id: {id}, title: Item {id}}}"))
            .collect();
        format!(
            "- op: set_node_field\n  node: n_hardening\n  value: {{checklist: [{}]}}\n",
            items.join(", ")
        )
    };
    let shorter = accepted(&bypassed, &list(&["rollback", "docs"]));
    assert!(stale(&shorter).is_empty());
    let recorded = |records: &Records| {
        records.journeys[&LAUNCH.parse().unwrap()]
            .graph
            .state
            .overrides[&key(HARDENING)]
            .bypass
            .clone()
            .unwrap()
            .failures
    };
    assert_eq!(recorded(&shorter), BTreeSet::from([failure("docs")]));

    let readded = accepted(&shorter, &list(&["rollback", "docs", "load"]));
    assert_eq!(
        stale(&readded),
        BTreeSet::from([StaleReason::from(failure("load"))])
    );
}

/// G5: an edit that drops an item removes its tick in the same event, and putting the item
/// back leaves it unticked.
#[test]
fn an_edit_dropping_an_item_drops_its_tick_in_the_same_write() {
    let records = accepted(&ready(ITEMS), &ticks(&["rollback", "load"]));
    let shorter = "- op: set_node_field\n  node: n_hardening\n  value: {checklist: [{id: rollback, title: Rollback plan}, {id: docs, title: Runbook updated}]}\n";
    let patch = support::patch_to(&records, &format!("{{journey: {LAUNCH}}}"), shorter);
    let applied = support::apply(&records, &patch, &support::fixed_inputs()).unwrap();
    assert_eq!(applied.events().len(), 1);
    assert_eq!(removed_ticks(&applied), items(&["load"]));
    assert_eq!(ticked(applied.records()), items(&["rollback"]));

    let restored = accepted(
        applied.records(),
        "- op: set_node_field\n  node: n_hardening\n  value: {checklist: [{id: rollback, title: Rollback plan}, {id: load, title: Load test}, {id: docs, title: Runbook updated}]}\n",
    );
    assert_eq!(ticked(&restored), items(&["rollback"]));

    // Retitling an item keeps its tick.
    let retitled = accepted(
        &restored,
        "- op: set_node_field\n  node: n_hardening\n  value: {checklist: [{id: rollback, title: Rolled back}, {id: load, title: Load test}, {id: docs, title: Runbook updated}]}\n",
    );
    assert_eq!(ticked(&retitled), items(&["rollback"]));
}

/// A16, G5: the guard reads the flag, an empty list meets it, and a deliverable has the same
/// guard as an action.
#[test]
fn the_guard_reads_the_flag_and_counts_only_unticked_items() {
    // The flag off: the items are there, and nothing is needed to complete.
    let unflagged = ITEMS.replace("  requires_checklist: true\n", "");
    let done = accepted(&ready(&unflagged), DONE);
    assert!(stale(&done).is_empty());
    assert_eq!(
        count(&done),
        Some(ChecklistCount {
            ticked: 0,
            total: 3
        })
    );

    // The flag on with no items.
    let done = accepted(&ready("  requires_checklist: true\n"), DONE);
    assert!(stale(&done).is_empty());
    assert_eq!(count(&done), None);

    // A deliverable: refused, then accepted with the tick in the same patch.
    let records = launch_after("", 3);
    let records = accepted(
        &records,
        "- op: set_node_field\n  node: n_features\n  value: {checklist: [{id: spec, title: Spec written}]}\n\
- op: set_node_field\n  node: n_features\n  value: {requires_checklist: true}\n",
    );
    let complete = "- op: transition\n  node: n_features\n  transition: complete\n";
    let found = refusals(&records, complete);
    assert_eq!(found[0].failures, BTreeSet::from([failure("spec")]));
    accepted(
        &records,
        &format!("- op: set_ticked\n  node: n_features\n  item: spec\n  ticked: true\n{complete}"),
    );
}

/// G5: an item must be on the node's checklist; setting an item to the state it has changes
/// nothing, and writes no history line.
#[test]
fn ticks_name_real_items_and_a_repeat_writes_nothing() {
    let records = ready(ITEMS);
    for bad in [
        tick("nope", true),
        "- op: set_ticked\n  node: n_kickoff\n  item: rollback\n  ticked: true\n".to_string(),
    ] {
        assert_eq!(
            violation_codes(&refusals(&records, &bad)),
            [ViolationCode::UnresolvedReference],
            "{bad}"
        );
    }

    let once = accepted(&records, &tick("load", true));
    let again = support::patch_to(
        &once,
        &format!("{{journey: {LAUNCH}}}"),
        &tick("load", true),
    );
    let applied = support::apply(&once, &again, &support::fixed_inputs()).unwrap();
    assert_eq!(ticked(applied.records()), ticked(&once));
    assert!(applied.events().iter().all(|event| event.delta.is_empty()));

    let nothing = support::patch_to(
        &once,
        &format!("{{journey: {LAUNCH}}}"),
        &tick("docs", false),
    );
    let applied = support::apply(&once, &nothing, &support::fixed_inputs()).unwrap();
    assert_eq!(ticked(applied.records()), ticked(&once));
    assert!(applied.events().iter().all(|event| event.delta.is_empty()));

    // Neither is a line of history; the tick that changed something is.
    let graph = support::journey_graph(applied.records(), LAUNCH);
    let _ = graph;
    let history = |events: &[cairn_schema::Event]| {
        cairn_engine::history(events, None, cairn_schema::Cursor::START)
            .patches
            .iter()
            .map(|patch| patch.events.len())
            .sum::<usize>()
    };
    assert_eq!(history(applied.events()), 0);
    let changed = support::patch_to(
        &records,
        &format!("{{journey: {LAUNCH}}}"),
        &tick("load", true),
    );
    let applied = support::apply(&records, &changed, &support::fixed_inputs()).unwrap();
    assert_eq!(history(applied.events()), 1);
}

const SIGNOFF: &str = "  - {id: signoff, title: Signed off, by_person: true}\n";

fn with_signoff() -> String {
    format!("{ITEMS}{SIGNOFF}")
}

/// `inputs` with the agent `ag_helper` acting for the same user.
fn agent_inputs() -> ApplyInputs {
    let mut inputs = support::fixed_inputs();
    inputs.actor.agent = Some("ag_helper".parse().unwrap());
    inputs
}

fn as_agent(records: &Records, mutations: &str) -> Result<Applied, Rejection> {
    let patch = support::patch_to(records, &format!("{{journey: {LAUNCH}}}"), mutations);
    support::apply(records, &patch, &agent_inputs())
}

fn agent_refusals(records: &Records, mutations: &str) -> Vec<Violation> {
    match as_agent(records, mutations) {
        Err(Rejection::Invalid { violations }) => violations.as_slice().to_vec(),
        other => panic!("expected a refusal: {other:#?}"),
    }
}

/// G5, I7: only a person ticks an item kept for a person. An agent's tick is refused, an
/// agent's completing anyway past it while unticked is refused, a person's tick and anyone's
/// untick are accepted, and once a person has ticked it an agent may complete.
#[test]
fn an_agent_cannot_tick_or_complete_anyway_past_an_item_kept_for_a_person() {
    let records = ready(&with_signoff());

    let found = agent_refusals(&records, &tick("signoff", true));
    assert_eq!(violation_codes(&found), [ViolationCode::KeptForAPerson]);
    assert_eq!(
        found[0].message,
        "Only a person can tick \"Signed off\"; ask them to tick it in Cairn."
    );
    assert_eq!(
        found[0].at.subject,
        Some(cairn_schema::Subject::Node(key(HARDENING)))
    );
    // The refusal covers the whole patch: the other tick sent with it is not written.
    let both = format!("{}{}", tick("load", true), tick("signoff", true));
    assert_eq!(
        violation_codes(&agent_refusals(&records, &both)),
        [ViolationCode::KeptForAPerson]
    );
    // An agent may tick an ordinary item.
    as_agent(&records, &tick("load", true)).unwrap();

    let by_person = accepted(&records, &tick("signoff", true));
    assert_eq!(ticked(&by_person), items(&["signoff"]));
    // Sending the tick again, as an agent, changes nothing and is accepted.
    let repeat = as_agent(&by_person, &tick("signoff", true)).unwrap();
    assert!(repeat.events().iter().all(|event| event.delta.is_empty()));
    let unticked = as_agent(&by_person, &tick("signoff", false)).unwrap();
    assert!(ticked(unticked.records()).is_empty());

    // Completing anyway past the unticked item is refused, naming it.
    let found = agent_refusals(&records, ANYWAY);
    assert_eq!(violation_codes(&found), [ViolationCode::KeptForAPerson]);
    assert_eq!(found[0].failures, BTreeSet::from([failure("signoff")]));
    // A person may; the plain completion is refused as before.
    accepted(&records, ANYWAY);
    let plain = agent_refusals(&records, DONE);
    assert_eq!(violation_codes(&plain), [ViolationCode::GuardFailed; 4]);

    // With the person's tick in, completing anyway past the others is accepted and records
    // them; so is a plain completion once every item is ticked.
    let signed = accepted(&records, &ticks(&["rollback", "docs", "signoff"]));
    let anyway = as_agent(&signed, ANYWAY).unwrap();
    let recorded = anyway.records().journeys[&LAUNCH.parse().unwrap()]
        .graph
        .state
        .overrides[&key(HARDENING)]
        .bypass
        .clone()
        .unwrap();
    assert_eq!(recorded.failures, BTreeSet::from([failure("load")]));
    let everything = accepted(&records, &ticks(&["rollback", "load", "docs", "signoff"]));
    as_agent(&everything, DONE).unwrap();
}

/// G5, I6, I7: an agent's drafted tick of an item kept for a person is refused when a person
/// applies the proposal, because the apply acts as the proposal's agent; the review lists the
/// refusal, and the proposal stays open.
#[test]
fn a_person_applying_an_agents_proposal_cannot_tick_an_item_kept_for_a_person() {
    let records = ready(&with_signoff());
    let draft = support::draft(&format!(
        "title: Sign off\ndestination_revision: {}\nmutations:\n{}",
        records
            .revision(&cairn_schema::Domain::Journey(LAUNCH.parse().unwrap()))
            .get(),
        tick("signoff", true)
    ));
    let target = format!("{{proposal: {{id: pr_signoff, destination: {{journey: {LAUNCH}}}}}}}");
    let mutation = cairn_schema::Mutation::CreateProposal { proposal: draft };
    let created = support::patch_to(
        &records,
        &target,
        &format!("- {}\n", cairn_schema::to_json(&mutation).unwrap()),
    );
    let records = support::apply(&records, &created, &agent_inputs())
        .unwrap()
        .records()
        .clone();
    let proposal = &records.proposals[&"pr_signoff".parse().unwrap()];
    assert_eq!(proposal.proposing_agent, Some("ag_helper".parse().unwrap()));

    let refused = support::apply_proposal(&records, "pr_signoff");
    assert_eq!(support::codes(refused), [ViolationCode::KeptForAPerson]);

    // The review runs the draft as the apply would: the proposal's agent, not the viewer.
    let mut review = support::fixed_inputs();
    review.actor = proposal.actor();
    let candidate =
        cairn_engine::candidate(&records, &proposal.destination, &proposal.draft, &review);
    let violations = candidate.after.expect_err("the review lists the refusal");
    assert_eq!(
        violation_codes(&violations),
        [ViolationCode::KeptForAPerson]
    );

    // A person's proposal that an agent adds the tick to is the agent's from then on: its
    // user applying it is refused too.
    let by_person = support::propose(
        &ready(&with_signoff()),
        "pr_extended",
        &format!("{{journey: {LAUNCH}}}"),
        &support::draft(&format!(
            "title: Sign off\ndestination_revision: {}\nmutations:\n{}",
            records
                .revision(&cairn_schema::Domain::Journey(LAUNCH.parse().unwrap()))
                .get(),
            tick("load", true)
        )),
    );
    assert_eq!(
        by_person.proposals[&"pr_extended".parse().unwrap()].proposing_agent,
        None
    );
    let made = &by_person.proposals[&"pr_extended".parse().unwrap()];
    let extend = support::patch_to(
        &by_person,
        &format!("{{proposal: {{id: pr_extended, destination: {{journey: {LAUNCH}}}}}}}"),
        &format!(
            "- op: extend_proposal\n  destination_revision: {}\n  mutations:\n  - op: set_ticked\n    node: {HARDENING}\n    item: signoff\n    ticked: true\n",
            made.draft.destination_revision.get()
        ),
    );
    let extended = support::apply(&by_person, &extend, &agent_inputs()).unwrap();
    assert_eq!(
        support::codes(support::apply_proposal(extended.records(), "pr_extended")),
        [ViolationCode::KeptForAPerson]
    );

    // The same draft by a person applies.
    let by_person = support::propose(
        &ready(&with_signoff()),
        "pr_person",
        &format!("{{journey: {LAUNCH}}}"),
        &proposal.draft,
    );
    let applied = support::apply_proposal(&by_person, "pr_person").unwrap();
    assert_eq!(ticked(applied.records()), items(&["signoff"]));
}

/// G5: marking an item for a person removes its tick in the same write, so a node it guarded
/// is stale; editing it back, or re-sending the same mark, keeps the tick.
#[test]
fn marking_an_item_for_a_person_removes_its_tick() {
    let list = |rollback: &str| {
        format!(
            "- op: set_node_field\n  node: n_hardening\n  value: {{checklist: [{{id: rollback, title: Rollback plan{rollback}}}, {{id: load, title: Load test}}, {{id: docs, title: Runbook updated}}]}}\n"
        )
    };
    let done = accepted(
        &ready(ITEMS),
        &format!("{}{DONE}", ticks(&["rollback", "load", "docs"])),
    );
    assert!(stale(&done).is_empty());

    let patch = support::patch_to(
        &done,
        &format!("{{journey: {LAUNCH}}}"),
        &list(", by_person: true"),
    );
    let marked = support::apply(&done, &patch, &support::fixed_inputs()).unwrap();
    assert_eq!(marked.events().len(), 1);
    assert_eq!(removed_ticks(&marked), items(&["rollback"]));
    assert_eq!(ticked(marked.records()), items(&["load", "docs"]));
    assert_eq!(
        stale(marked.records()),
        BTreeSet::from([StaleReason::from(failure("rollback"))])
    );

    // A person ticks it again; re-sending the mark, then dropping it, keeps that tick.
    let signed = accepted(marked.records(), &tick("rollback", true));
    assert!(stale(&signed).is_empty());
    let again = accepted(&signed, &list(", by_person: true"));
    assert_eq!(ticked(&again), items(&["rollback", "load", "docs"]));
    let unmarked = accepted(&again, &list(""));
    assert_eq!(ticked(&unmarked), items(&["rollback", "load", "docs"]));
}
