//! A4, A9, E3, F3, F5, D7: a days decision that feeds an estimate, on the product launch. While
//! its answer is in effect it is the estimate of the beta's feedback action; otherwise the
//! action's own estimate is. The dates, the shortfall and the plan's consistency all read the
//! estimate in effect.
#![cfg(test)]

use crate::engine::support;

use cairn_engine::Records;
use cairn_schema::{
    AnswerValue, Consequences, ConstraintSource, Days, EstimateInEffect, Mutation, NodeDates,
    NodeField, NodeFieldValue, Rejection, Violation, ViolationCode,
};
use support::key;

const JOURNEY: &str = "j_launch";

/// The launch before its decision is answered: through the step that completes the code freeze.
fn unanswered() -> Records {
    support::after("product-launch", 4)
}

fn dates_on(records: &Records, node: &str, today: &str) -> NodeDates {
    let derived = support::derived_on(records, JOURNEY, today.parse().unwrap());
    let graph = support::journey_graph(records, JOURNEY);
    derived.dates().node(&graph, &key(node))
}

fn estimate_on(records: &Records, today: &str) -> Option<EstimateInEffect> {
    dates_on(records, "n_beta_feedback", today).estimate
}

fn answer(days: u32) -> String {
    format!("- op: answer\n  decision: n_beta_days\n  value: {{days: {days}}}\n")
}

fn caused(before: &Records, patch: &str, today: &str) -> Consequences {
    let after = support::accepted_on(before, JOURNEY, patch);
    let side = |records: &Records| {
        (
            support::journey_graph(records, JOURNEY),
            support::derived_on(records, JOURNEY, today.parse().unwrap()),
        )
    };
    let (before_graph, before) = side(before);
    let (after_graph, after) = side(&after);
    cairn_engine::consequences(&before_graph, &before, &after_graph, &after)
}

/// The violations a patch to the launch is rejected with.
fn rejected(records: &Records, mutations: &str) -> Vec<Violation> {
    let patch = support::patch_to(records, &format!("{{journey: {JOURNEY}}}"), mutations);
    match support::apply(records, &patch, &support::fixed_inputs()) {
        Err(Rejection::Invalid { violations }) => violations.as_slice().to_vec(),
        other => panic!("expected the patch to be invalid, got {other:#?}"),
    }
}

fn days(count: u32) -> Days {
    Days::try_from(count).unwrap()
}

/// What a decision's answer does to the estimate: nothing until it is answered, then it is the
/// estimate, until the decision is skipped or reopened.
#[test]
fn the_answer_is_the_estimate_while_it_is_in_effect() {
    let before = unanswered();
    assert_eq!(
        estimate_on(&before, "2026-11-09"),
        Some(EstimateInEffect {
            days: days(5),
            fed_by: None
        }),
        "the action's own estimate until the decision is answered"
    );
    let answered = support::accepted_on(&before, JOURNEY, &answer(10));
    let fed = EstimateInEffect {
        days: days(10),
        fed_by: Some(key("n_beta_days")),
    };
    assert_eq!(estimate_on(&answered, "2026-11-09"), Some(fed.clone()));
    let revised = support::accepted_on(&answered, JOURNEY, &answer(8));
    assert_eq!(estimate_on(&revised, "2026-11-09").unwrap().days, days(8));

    let reopened = support::accepted_on(
        &answered,
        JOURNEY,
        "- op: transition\n  node: n_beta_days\n  transition: reopen\n",
    );
    let skipped = support::accepted_on(
        &before,
        JOURNEY,
        "- op: transition\n  node: n_beta_days\n  transition: {skip: {reason: Not needed.}}\n",
    );
    for (what, records) in [("reopened", &reopened), ("skipped", &skipped)] {
        assert_eq!(
            estimate_on(records, "2026-11-09"),
            Some(EstimateInEffect {
                days: days(5),
                fed_by: None
            }),
            "a {what} decision falls back to the action's own estimate"
        );
    }
}

/// F3, F6, D7: the answer moves the dates, makes the stage short when it does not fit, and the
/// patch reports the new shortfall; answering less takes it away.
#[test]
fn an_answer_moves_the_dates_and_can_make_the_stage_short() {
    let before = unanswered();
    let today = "2026-11-09";
    assert_eq!(dates_on(&before, "n_beta_feedback", today).shortfall, None);
    let ten = answer(10);
    let found = caused(&before, &ten, today);
    let nodes: Vec<_> = found.shortfalls.iter().map(|short| &short.node).collect();
    assert!(
        nodes.contains(&&key("n_beta_feedback")),
        "the answer's consequences list the new shortfall: {found:#?}"
    );

    let answered = support::accepted_on(&before, JOURNEY, &ten);
    let short = dates_on(&answered, "n_beta_feedback", today);
    let shortfall = short
        .shortfall
        .as_ref()
        .expect("ten days do not fit the beta");
    assert_eq!(shortfall.shortfall_days, 1);
    assert!(
        shortfall.chain.constraints.iter().any(|step| step.source
            == ConstraintSource::Estimate {
                node: key("n_beta_feedback"),
                fed_by: Some(key("n_beta_days"))
            }),
        "the chain runs through the estimate, named for the answer that sets it: {shortfall:#?}"
    );
    assert_eq!(
        short.estimate.unwrap().fed_by,
        Some(key("n_beta_days")),
        "and that estimate is the answer's"
    );
    let stage = dates_on(&answered, "n_beta", today);
    let stage_short = stage.shortfall.as_ref().expect("the beta stage is short");
    assert!(
        stage_short.chain.constraints.iter().any(|step| step.source
            == ConstraintSource::Estimate {
                node: key("n_beta_feedback"),
                fed_by: Some(key("n_beta_days"))
            }),
        "the beta stage's chain names the answer too: {stage_short:#?}"
    );

    // The latest start follows the answer: the same due date, less the days the work takes.
    let latest = |records: &Records| {
        dates_on(records, "n_beta_feedback", today)
            .latest_start
            .unwrap()
            .date
    };
    let three = support::accepted_on(&before, JOURNEY, &answer(3));
    assert_eq!(
        latest(&three).since(latest(&answered)).unwrap().get_days(),
        7
    );
    assert_eq!(dates_on(&three, "n_beta_feedback", today).shortfall, None);
}

/// F5: an answer the beta's window cannot hold is rejected like any write, and the fix it
/// offers is a shorter answer, not an edit of the action's own estimate.
#[test]
fn an_answer_that_contradicts_the_plan_is_rejected_with_the_answer_as_the_fix() {
    let violations = rejected(&unanswered(), &answer(12));
    let [found] = violations.as_slice() else {
        panic!("one violation: {violations:#?}");
    };
    assert_eq!(found.code, ViolationCode::ContradictoryChain);
    let chains = found.chains.as_ref().unwrap().chains.as_slice();
    assert_eq!(chains[0].shortfall_days, 2);
    assert!(
        chains[0].chain.constraints.iter().any(|step| step.source
            == ConstraintSource::Estimate {
                node: key("n_beta_feedback"),
                fed_by: Some(key("n_beta_days"))
            }),
        "the rejected chain names the answer being tried, though none is saved yet: {:#?}",
        chains[0].chain
    );
    let fixes = &chains[0].resolutions;
    assert!(
        fixes.iter().any(|fix| matches!(
            fix,
            Mutation::Answer { decision, value: AnswerValue::Days(shorter), .. }
                if *decision == key("n_beta_days") && *shorter == days(10)
        )),
        "the fix answers the decision with the days that fit: {fixes:#?}"
    );
    assert!(
        !fixes.iter().any(|fix| matches!(
            fix,
            Mutation::SetNodeField {
                value: NodeFieldValue::Estimate(_),
                ..
            }
        )),
        "no fix edits the estimate the answer replaces: {fixes:#?}"
    );
}

/// A node is fed by one decision, and only work has an estimate.
#[test]
fn feeding_names_work_once() {
    let before = unanswered();
    let decision = |feeds: &str| {
        format!(
            "- op: add_node\n  node: {{key: n_more_days, id: more-days, kind: decision, title: More days, prompt: How long?, answer_type: days, feeds_estimate: {feeds}}}\n"
        )
    };
    let twice = rejected(&before, &decision("n_beta_feedback"));
    assert!(
        twice
            .iter()
            .any(|found| found.code == ViolationCode::SeveralFeedingDecisions
                && found.at.field == Some(NodeField::FeedsEstimate)),
        "{twice:#?}"
    );
    for not_work in ["n_launch", "n_beta"] {
        let wrong = rejected(&before, &decision(not_work));
        assert!(
            wrong
                .iter()
                .any(|found| found.code == ViolationCode::FeedsEstimateNotWork),
            "{not_work}: {wrong:#?}"
        );
    }
    support::accepted_on(&before, JOURNEY, &decision("n_hardening"));
}

/// A18: the fed action cannot be removed while the decision names it, until the field is
/// cleared in the same patch.
#[test]
fn removing_the_fed_action_needs_the_field_cleared() {
    let before = unanswered();
    let remove = "- op: remove_node\n  removal:\n    node: n_beta_feedback\n    edges: [{node: n_beta_feedback, requires: n_beta_days}]\n";
    let found = rejected(&before, remove);
    assert!(
        found
            .iter()
            .any(|found| found.code == ViolationCode::DanglingReference),
        "{found:#?}"
    );
    let cleared = format!(
        "- op: set_node_field\n  node: n_beta_days\n  value: {{feeds_estimate: null}}\n{remove}"
    );
    let after = support::accepted_on(&before, JOURNEY, &cleared);
    assert!(
        support::journey_graph(&after, JOURNEY)
            .document()
            .nodes
            .get(&key("n_beta_feedback"))
            .is_none()
    );
}
