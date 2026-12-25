//! A person is shared or kept to one journey (E8): a kept identity is named only by its
//! journey and that journey's proposals, never by another journey or a route; sharing is
//! always allowed and keeping is refused while anything else names the person; a merge never
//! lets a kept person absorb a stranger; deleting a journey deletes the people kept to it.
#![cfg(test)]

use crate::engine::support;

use cairn_engine::Records;
use cairn_schema::{Rejection, Subject, Violation, ViolationCode};

/// Quinn, kept to the bake-off by its fixture.
const QUINN: &str = "who_m4s8zc3vqx5hpa7e";
/// Rhea, shared, created beside Quinn.
const RHEA: &str = "who_t9n3ew6ykb2djrf5";
/// Ana, a shared person every scenario shares.
const ANA: &str = "who_k3d7qm2xw5tn6pfa";
const OWN: &str = "j_bakeoff";
const OTHER: &str = "j_other";

const DECISION: &str = "- op: add_node\n  node: {key: n_who, id: who, kind: decision, title: Who, prompt: Who?, answer_type: identity}\n";

/// The finished bake-off (journey `j_bakeoff`, Quinn kept to it, Rhea shared) beside a second
/// journey `j_other`, each with an identity decision `n_who`.
fn world() -> Records {
    let records = support::finished("bake-off");
    let records = support::accepted_to(
        &records,
        &format!("{{journey: {OTHER}}}"),
        "- op: create_journey\n  name: Other\n",
    );
    let records = support::accepted_to(&records, &format!("{{journey: {OTHER}}}"), DECISION);
    support::accepted_to(&records, &format!("{{journey: {OWN}}}"), DECISION)
}

fn on(journey: &str) -> String {
    format!("{{journey: {journey}}}")
}

fn apply(
    records: &Records,
    target: &str,
    mutations: &str,
) -> Result<cairn_engine::Applied, Rejection> {
    let patch = support::patch_to(records, target, mutations);
    support::apply(records, &patch, &support::fixed_inputs())
}

fn violations(result: Result<cairn_engine::Applied, Rejection>) -> Vec<Violation> {
    match result {
        Err(Rejection::Invalid { violations }) => violations.as_slice().to_vec(),
        Err(other) => panic!("expected an invalid rejection, got {other:#?}"),
        Ok(applied) => panic!("expected a rejection, got {:#?}", applied.events()),
    }
}

fn accepted(records: &Records, target: &str, mutations: &str) -> Records {
    support::accepted_to(records, target, mutations)
}

fn journey_revision(records: &Records, journey: &str) -> u32 {
    records.journeys[&journey.parse().unwrap()].revision.get()
}

fn kept_to(records: &Records, key: &str) -> Option<String> {
    records
        .deployment
        .identities
        .get(&key.parse().unwrap())
        .and_then(|identity| identity.journey.as_ref().map(ToString::to_string))
}

/// One way a graph names a person, each written for `who`.
fn namings(who: &str) -> Vec<(&'static str, String)> {
    vec![
        (
            "answer",
            format!("- op: answer\n  decision: n_who\n  value: {{identity: {who}}}\n"),
        ),
        (
            "role fill",
            format!(
                "- op: add_role\n  role: {{key: r_lead, id: lead, title: Lead}}\n- op: fill_role\n  role: r_lead\n  identities: [{who}]\n"
            ),
        ),
        (
            "participation",
            format!(
                "- op: add_participation_kind\n  kind: {{key: k_lead, id: lead, title: Lead}}\n- op: add_node\n  node: {{key: n_part, id: part, kind: action, title: Part, participations: {{k_lead: [{who}]}}}}\n"
            ),
        ),
        (
            "owner",
            format!("- op: edit_journey\n  name: Renamed\n  owners: [{who}]\n"),
        ),
        (
            "condition",
            format!(
                "- op: add_node\n  node: {{key: n_gated, id: gated, kind: action, title: Gated, relevant_when: {{equals: {{decision: n_who, value: {who}}}}}}}\n"
            ),
        ),
    ]
}

/// E8: another journey cannot name a person kept to this one by any reference (an answer, a
/// role fill, a participation, an owner, a condition value), and the same reference in the
/// journey they are kept to is accepted. A check on creating the person alone would let the
/// other journey name them by key, and deleting the journey would then leave it naming
/// nobody.
#[test]
fn another_journey_cannot_name_a_kept_person_by_any_reference() {
    let records = world();
    for (kind, mutations) in namings(QUINN) {
        let found = violations(apply(&records, &on(OTHER), &mutations));
        let kept: Vec<_> = found
            .iter()
            .filter(|found| found.code == ViolationCode::IdentityNotShared)
            .collect();
        assert!(!kept.is_empty(), "{kind}: {found:#?}");
        assert!(
            kept.iter()
                .all(|found| found.message.contains("kept to another journey")),
            "{kind}: {found:#?}"
        );
        assert!(
            found
                .iter()
                .all(|found| found.code == ViolationCode::IdentityNotShared),
            "{kind}: {found:#?}"
        );
        apply(&records, &on(OWN), &mutations)
            .unwrap_or_else(|rejection| panic!("{kind} in its own journey: {rejection:#?}"));
    }
    // The answer is reported at its decision, which a person finds on the canvas.
    let (_, answer) = namings(QUINN).remove(0);
    let found = violations(apply(&records, &on(OTHER), &answer));
    assert_eq!(
        found[0].at.subject,
        Some(Subject::Node("n_who".parse().unwrap()))
    );
    assert!(!found[0].message.contains("who_"), "{}", found[0].message);
    // A shared person is named anywhere.
    for (kind, mutations) in namings(RHEA) {
        apply(&records, &on(OTHER), &mutations)
            .unwrap_or_else(|rejection| panic!("{kind} naming a shared person: {rejection:#?}"));
    }
}

/// E8: a patch that creates a kept person and names them in its own journey is accepted in
/// either order, with the journey they are kept to created in the same patch or already there.
#[test]
fn a_kept_person_is_created_and_named_in_either_order() {
    let records = world();
    let create = format!(
        "- op: create_identity\n  identity: {{key: who_new, name: New, journey: {OTHER}}}\n"
    );
    let answer = "- op: answer\n  decision: n_who\n  value: {identity: who_new}\n";
    for mutations in [format!("{create}{answer}"), format!("{answer}{create}")] {
        let after = accepted(&records, &on(OTHER), &mutations);
        assert_eq!(kept_to(&after, "who_new").as_deref(), Some(OTHER));
    }
    // A patch that creates its journey holds the person and the journey in one patch, in any
    // order, directly or as a proposal that creates its destination.
    let journey = "- op: create_journey\n  name: Fresh\n";
    let create = "- op: create_identity\n  identity: {key: who_new, name: New, journey: j_fresh}\n";
    let answer = "- op: answer\n  decision: n_who\n  value: {identity: who_new}\n";
    for mutations in [
        format!("{journey}{create}"),
        format!("{create}{journey}"),
        format!("{journey}{DECISION}{create}{answer}"),
        format!("{create}{journey}{DECISION}{answer}"),
        format!("{journey}{DECISION}{answer}{create}"),
    ] {
        let direct = accepted(&records, &on("j_fresh"), &mutations);
        assert_eq!(
            kept_to(&direct, "who_new").as_deref(),
            Some("j_fresh"),
            "{mutations}"
        );
        let proposed = support::propose(
            &records,
            "pr_fresh",
            "{journey: j_fresh}",
            &support::draft(&format!(
                "title: Start fresh\ndestination_revision: 0\nmutations:\n{mutations}"
            )),
        );
        let applied = support::apply_proposal(&proposed, "pr_fresh")
            .unwrap_or_else(|rejection| panic!("{mutations}\n{rejection:#?}"));
        assert_eq!(
            kept_to(applied.records(), "who_new").as_deref(),
            Some("j_fresh")
        );
    }
    // A journey no mutation creates is still missing.
    let found = violations(apply(&records, &on("j_fresh"), create));
    assert_eq!(found[0].code, ViolationCode::TargetMissing, "{found:#?}");
}

/// E8: a person kept to a journey that does not exist is refused, in words.
#[test]
fn a_person_is_not_kept_to_a_journey_that_does_not_exist() {
    let records = accepted(
        &world(),
        "deployment",
        "- op: create_identity\n  identity: {key: who_spare, name: Spare}\n",
    );
    let create =
        "- op: create_identity\n  identity: {key: who_new, name: New, journey: j_nowhere}\n";
    let found = violations(apply(&records, &on(OTHER), create));
    assert_eq!(found.len(), 1, "{found:#?}");
    assert_eq!(found[0].code, ViolationCode::TargetMissing);
    assert_eq!(
        found[0].at.subject,
        Some(Subject::Identity("who_new".parse().unwrap()))
    );
    assert!(
        found[0].message.contains("does not exist"),
        "{}",
        found[0].message
    );
    // An edit that keeps a person to a missing journey is refused the same way.
    let edit =
        "- op: edit_identity\n  identity: {key: who_spare, name: Spare, journey: j_nowhere}\n";
    let found = violations(apply(&records, "deployment", edit));
    assert_eq!(found[0].code, ViolationCode::TargetMissing, "{found:#?}");
    // A journey deleted in the same patch is a journey that does not exist.
    let revision = journey_revision(&records, OTHER);
    let both = format!(
        "- op: delete_journey\n  journey: {OTHER}\n  revision: {revision}\n- op: edit_identity\n  identity: {{key: who_spare, name: Spare, journey: {OTHER}}}\n"
    );
    let found = violations(apply(&records, "deployment", &both));
    assert_eq!(found[0].code, ViolationCode::TargetMissing, "{found:#?}");
}

/// E8: a route version names no kept person.
#[test]
fn a_route_version_cannot_name_a_kept_person() {
    let records = support::vendor_after(1);
    let records = accepted(
        &records,
        "deployment",
        "- op: create_identity\n  identity: {key: who_kept, name: Kept, journey: j_vendor_eval}\n",
    );
    let route = "{route: vendor-evaluation}";
    let naming = |who: &str| {
        format!(
            "- op: add_node\n  node: {{key: n_local, id: local, kind: action, title: Local, participations: {{k_owner: [{who}]}}}}\n"
        )
    };
    let found = violations(apply(&records, route, &naming("who_kept")));
    assert_eq!(found.len(), 1, "{found:#?}");
    assert_eq!(found[0].code, ViolationCode::IdentityNotShared);
    assert!(
        found[0]
            .message
            .contains("a route names only shared people"),
        "{}",
        found[0].message
    );
    apply(&records, route, &naming(ANA)).unwrap();
}

/// E8: a journey's proposal creates a person kept to its destination, previews clean, and
/// applies; the same proposal against another journey is refused.
#[test]
fn a_journey_proposal_creates_a_person_kept_to_its_destination() {
    let records = world();
    let draft = |journey: &str| {
        support::draft(&format!(
            "title: Name a new person\ndestination_revision: {}\nmutations:\n\
             - op: create_identity\n  identity: {{key: who_new, name: New, journey: {OWN}}}\n\
             - op: answer\n  decision: n_who\n  value: {{identity: who_new}}\n",
            journey_revision(&records, journey)
        ))
    };
    let proposed = support::propose(&records, "pr_new", &on(OWN), &draft(OWN));
    let shown = cairn_engine::preview(
        &proposed,
        &cairn_schema::Domain::Journey(OWN.parse().unwrap()),
        &proposed.proposals[&"pr_new".parse().unwrap()].draft,
        &support::fixed_inputs(),
        &support::derive_inputs_of(&proposed),
    );
    assert!(shown.violations.is_empty(), "{shown:#?}");
    let applied = support::apply_proposal(&proposed, "pr_new").unwrap();
    assert_eq!(kept_to(applied.records(), "who_new").as_deref(), Some(OWN));

    let elsewhere = support::propose(&records, "pr_other", &on(OTHER), &draft(OTHER));
    let found = violations(support::apply_proposal(&elsewhere, "pr_other"));
    assert!(
        found
            .iter()
            .any(|found| found.code == ViolationCode::IdentityNotShared),
        "{found:#?}"
    );
}

/// E8: keeping a shared person to a journey is refused while another journey names them, and
/// accepted once only that journey does; sharing a kept person is always accepted, and
/// another journey can name them afterwards.
#[test]
fn keeping_is_checked_and_sharing_is_free() {
    let records = world();
    let name =
        |who: &str| format!("- op: answer\n  decision: n_who\n  value: {{identity: {who}}}\n");
    let records = accepted(&records, &on(OTHER), &name(RHEA));
    let records = accepted(&records, &on(OWN), &name(RHEA));
    let keep = |journey: &str| {
        format!(
            "- op: edit_identity\n  identity: {{key: {RHEA}, name: Rhea Patel, journey: {journey}}}\n"
        )
    };
    let found = violations(apply(&records, "deployment", &keep(OWN)));
    assert_eq!(found.len(), 1, "{found:#?}");
    assert_eq!(found[0].code, ViolationCode::IdentityNotShared);
    assert!(
        found[0].message.contains("\"Other\""),
        "names the journey: {}",
        found[0].message
    );
    assert!(!found[0].message.contains(OTHER), "{}", found[0].message);
    assert!(
        found[0].message.contains("stay shared"),
        "{}",
        found[0].message
    );
    assert!(
        found[0]
            .related
            .contains(&Subject::Journey(OTHER.parse().unwrap()))
    );
    // Only the journey they are kept to names them once the other journey drops its decision
    // and with it the answer.
    let only_own = accepted(
        &records,
        &on(OTHER),
        "- op: remove_node\n  removal: {node: n_who}\n",
    );
    let kept = accepted(&only_own, "deployment", &keep(OWN));
    assert_eq!(kept_to(&kept, RHEA).as_deref(), Some(OWN));
    // Moving a person kept to the bake-off to another journey is a keep too: refused while
    // the bake-off names them.
    let moved = violations(apply(&kept, "deployment", &keep(OTHER)));
    assert_eq!(
        moved[0].code,
        ViolationCode::IdentityNotShared,
        "{moved:#?}"
    );
    // Sharing is always accepted, and the other journey can name them afterwards.
    let share = format!("- op: edit_identity\n  identity: {{key: {RHEA}, name: Rhea Patel}}\n");
    let shared = accepted(&kept, "deployment", &share);
    assert_eq!(kept_to(&shared, RHEA), None);
    let again = accepted(
        &shared,
        &on(OTHER),
        &DECISION
            .replace("n_who", "n_again")
            .replace("id: who", "id: again"),
    );
    accepted(&again, &on(OTHER), &name(RHEA).replace("n_who", "n_again"));
}

/// E8: a kept person's aliases count: keeping a person is refused while another journey names
/// the key of someone merged into them.
#[test]
fn keeping_a_person_checks_the_keys_merged_into_them() {
    let records = world();
    let revision = journey_revision(&records, OTHER);
    let records = accepted(
        &records,
        &on(OTHER),
        &format!("- op: answer\n  decision: n_who\n  value: {{identity: {ANA}}}\n"),
    );
    let _ = revision;
    let merge = format!(
        "- op: merge_identities\n  survivor: {RHEA}\n  merged: [{ANA}]\n  journeys: {{{OTHER}: {}, {OWN}: {}}}\n",
        journey_revision(&records, OTHER),
        journey_revision(&records, OWN)
    );
    let found = apply(&records, "deployment", &merge);
    let merged = match found {
        Ok(applied) => applied.records().clone(),
        Err(rejection) => panic!("{rejection:#?}"),
    };
    let keep = format!(
        "- op: edit_identity\n  identity: {{key: {RHEA}, name: Rhea Patel, journey: {OWN}}}\n"
    );
    let found = violations(apply(&merged, "deployment", &keep));
    assert_eq!(
        found[0].code,
        ViolationCode::IdentityNotShared,
        "{found:#?}"
    );
}

/// E8: a shared person merges into a kept one only if nothing is lost: refused. A kept person
/// merges into a shared one, and the journey's references resolve through the alias.
#[test]
fn a_merge_never_lets_a_kept_person_absorb_a_shared_one() {
    let records = world();
    let into_kept = format!(
        "- op: merge_identities\n  survivor: {QUINN}\n  merged: [{RHEA}]\n  journeys: {{{OWN}: {}}}\n",
        journey_revision(&records, OWN)
    );
    let found = violations(apply(&records, "deployment", &into_kept));
    assert_eq!(found.len(), 1, "{found:#?}");
    assert_eq!(found[0].code, ViolationCode::IdentityNotShared);
    assert!(
        found[0]
            .message
            .contains("merge into a shared person instead"),
        "{}",
        found[0].message
    );

    let into_shared = format!(
        "- op: merge_identities\n  survivor: {RHEA}\n  merged: [{QUINN}]\n  journeys: {{{OWN}: {}}}\n",
        journey_revision(&records, OWN)
    );
    let merged = accepted(&records, "deployment", &into_shared);
    assert_eq!(kept_to(&merged, RHEA), None);
    let judges = merged.journeys[&OWN.parse().unwrap()]
        .graph
        .state
        .answers
        .get(&"n_judges".parse().unwrap())
        .expect("the judges answer stays");
    let cairn_schema::AnswerValue::IdentityList(judges) = judges else {
        panic!("{judges:?}")
    };
    // The answer still holds the key as written; it resolves to the survivor.
    assert!(judges.iter().any(|key| key.as_str() == QUINN));
    assert!(
        merged
            .deployment
            .aliases
            .contains_key(&QUINN.parse().unwrap())
    );
    // A kept person absorbs people kept to the same journey.
    let created = accepted(
        &records,
        "deployment",
        &format!(
            "- op: create_identity\n  identity: {{key: who_twin, name: Twin, journey: {OWN}}}\n"
        ),
    );
    let twins = format!(
        "- op: merge_identities\n  survivor: {QUINN}\n  merged: [who_twin]\n  journeys: {{{OWN}: {}}}\n",
        journey_revision(&records, OWN)
    );
    accepted(&created, "deployment", &twins);
    // And refuses one kept to another journey.
    let created = accepted(
        &records,
        "deployment",
        &format!(
            "- op: create_identity\n  identity: {{key: who_twin, name: Twin, journey: {OTHER}}}\n"
        ),
    );
    let found = violations(apply(&created, "deployment", &twins));
    assert_eq!(
        found[0].code,
        ViolationCode::IdentityNotShared,
        "{found:#?}"
    );
}

/// Whether the deployment holds `key` as an identity.
fn exists(records: &Records, key: &str) -> bool {
    records
        .deployment
        .identities
        .get(&key.parse().unwrap())
        .is_some()
}

/// `records` with a person `key` kept to `journey`.
fn with_kept(records: &Records, key: &str, journey: &str) -> Records {
    accepted(
        records,
        "deployment",
        &format!(
            "- op: create_identity\n  identity: {{key: {key}, name: Kept, journey: {journey}}}\n"
        ),
    )
}

/// E8, A19: hard-deleting a journey removes the people kept to it and every alias that
/// resolves to one of them; a shared person it named stays, and so do the people kept to
/// another journey. A journey that could name the deleted people would be left naming
/// nobody.
#[test]
fn deleting_a_journey_deletes_the_people_kept_to_it() {
    // An alias of Quinn: Quinn absorbs a twin kept to the same journey.
    let records = with_kept(&world(), "who_twin", OWN);
    let merge = format!(
        "- op: merge_identities\n  survivor: {QUINN}\n  merged: [who_twin]\n  journeys: {{{OWN}: {}}}\n",
        journey_revision(&records, OWN)
    );
    let records = accepted(&records, "deployment", &merge);
    assert!(
        records
            .deployment
            .aliases
            .contains_key(&"who_twin".parse().unwrap())
    );
    // The other journey tries to name Quinn first; were that accepted, the deletion below
    // would leave it naming nobody.
    let naming = format!("- op: answer\n  decision: n_who\n  value: {{identity: {QUINN}}}\n");
    let records =
        apply(&records, &on(OTHER), &naming).map_or(records, |applied| applied.records().clone());
    let records = with_kept(&records, "who_other", OTHER);
    let delete = format!(
        "- op: delete_journey\n  journey: {OWN}\n  revision: {}\n",
        journey_revision(&records, OWN)
    );
    let after = accepted(&records, "deployment", &delete);
    assert!(!exists(&after, QUINN) && !exists(&after, "who_twin"));
    assert!(
        after.deployment.aliases.is_empty(),
        "{:?}",
        after.deployment.aliases
    );
    for (id, journey) in &after.journeys {
        for (_, key) in journey.identity_mentions() {
            assert!(
                exists(&after, key.as_str()) || after.deployment.aliases.contains_key(key),
                "{id} names {key}, who no longer exists"
            );
        }
    }
    for shared in [RHEA, ANA, "who_other"] {
        assert!(exists(&after, shared), "{shared} stays");
    }
}

/// E8, A17: keeping a person is checked on the result of the patch: deleting the other
/// journey that names them in the same patch lets the keep through, before or after it.
#[test]
fn keeping_is_checked_on_the_result_whatever_the_order() {
    let name =
        |who: &str| format!("- op: answer\n  decision: n_who\n  value: {{identity: {who}}}\n");
    let records = accepted(&world(), &on(OTHER), &name(RHEA));
    let keep = format!(
        "- op: edit_identity\n  identity: {{key: {RHEA}, name: Rhea Patel, journey: {OWN}}}\n"
    );
    let delete = format!(
        "- op: delete_journey\n  journey: {OTHER}\n  revision: {}\n",
        journey_revision(&records, OTHER)
    );
    for mutations in [format!("{keep}{delete}"), format!("{delete}{keep}")] {
        let after = accepted(&records, "deployment", &mutations);
        assert_eq!(kept_to(&after, RHEA).as_deref(), Some(OWN), "{mutations}");
    }
    let found = violations(apply(&records, "deployment", &keep));
    assert_eq!(
        found[0].code,
        ViolationCode::IdentityNotShared,
        "{found:#?}"
    );
}

/// E8, A17: what a patch leaves is checked, not each step. Keeping a person and then deleting
/// the journey they are kept to would delete them while another journey names them; keeping
/// a person and then merging them into someone kept to the same journey would put the
/// other journey's reference into that journey's scope.
#[test]
fn a_combined_patch_cannot_leave_another_journey_naming_a_kept_person() {
    let name =
        |who: &str| format!("- op: answer\n  decision: n_who\n  value: {{identity: {who}}}\n");
    let records = accepted(
        &with_kept(&world(), "who_twin", OWN),
        &on(OTHER),
        &name(RHEA),
    );
    let keep = format!(
        "- op: edit_identity\n  identity: {{key: {RHEA}, name: Rhea Patel, journey: {OWN}}}\n"
    );
    let delete = format!(
        "- op: delete_journey\n  journey: {OWN}\n  revision: {}\n",
        journey_revision(&records, OWN)
    );
    let found = violations(apply(&records, "deployment", &format!("{keep}{delete}")));
    assert!(
        found
            .iter()
            .any(|found| found.code == ViolationCode::IdentityInUse),
        "{found:#?}"
    );
    let merge = format!(
        "- op: merge_identities\n  survivor: who_twin\n  merged: [{RHEA}]\n  journeys: {{{OTHER}: {}, {OWN}: {}}}\n",
        journey_revision(&records, OTHER),
        journey_revision(&records, OWN)
    );
    let found = violations(apply(&records, "deployment", &format!("{keep}{merge}")));
    assert!(
        found
            .iter()
            .any(|found| found.code == ViolationCode::IdentityNotShared),
        "{found:#?}"
    );
}

/// E8, A17: deleting a journey that names a person kept to a deleted journey passes in either
/// order of the deletions, as long as the patch leaves nothing naming them.
#[test]
fn deleting_the_journeys_that_name_a_kept_person_is_order_independent() {
    let name =
        |who: &str| format!("- op: answer\n  decision: n_who\n  value: {{identity: {who}}}\n");
    let records = accepted(&world(), &on(OTHER), &name(RHEA));
    let keep = format!(
        "- op: edit_identity\n  identity: {{key: {RHEA}, name: Rhea Patel, journey: {OWN}}}\n"
    );
    let delete = |journey: &str| {
        format!(
            "- op: delete_journey\n  journey: {journey}\n  revision: {}\n",
            journey_revision(&records, journey)
        )
    };
    for mutations in [
        format!("{keep}{}{}", delete(OWN), delete(OTHER)),
        format!("{keep}{}{}", delete(OTHER), delete(OWN)),
    ] {
        let after = accepted(&records, "deployment", &mutations);
        assert!(!exists(&after, RHEA), "{mutations}");
        assert!(!after.journeys.contains_key(&OWN.parse().unwrap()));
        assert!(!after.journeys.contains_key(&OTHER.parse().unwrap()));
    }
}

/// E8, A17: a kept person absorbs a shared one only if the person ends shared, in whichever
/// order the patch merges and shares.
#[test]
fn a_merge_into_a_kept_person_is_checked_on_the_result() {
    let records = world();
    let merge = format!(
        "- op: merge_identities\n  survivor: {QUINN}\n  merged: [{RHEA}]\n  journeys: {{{OWN}: {}}}\n",
        journey_revision(&records, OWN)
    );
    let share = format!("- op: edit_identity\n  identity: {{key: {QUINN}, name: Quinn}}\n");
    for mutations in [format!("{share}{merge}"), format!("{merge}{share}")] {
        let after = accepted(&records, "deployment", &mutations);
        assert_eq!(kept_to(&after, QUINN), None, "{mutations}");
    }
    let found = violations(apply(&records, "deployment", &merge));
    assert_eq!(found[0].code, ViolationCode::IdentityNotShared);
}

/// E8, A17: a stranger absorbed by a kept person who is then absorbed by another kept person
/// is a stranger to the final survivor.
#[test]
fn a_stranger_absorbed_through_a_kept_person_is_refused() {
    let records = with_kept(&with_kept(&world(), "who_a", OWN), "who_b", OWN);
    let patch = format!(
        "- op: merge_identities\n  survivor: who_a\n  merged: [{RHEA}]\n  journeys: {{{OWN}: {}}}\n\
         - op: merge_identities\n  survivor: who_b\n  merged: [who_a]\n  journeys: {{{OWN}: {}}}\n",
        journey_revision(&records, OWN),
        journey_revision(&records, OWN)
    );
    let found = violations(apply(&records, "deployment", &patch));
    assert!(
        found
            .iter()
            .any(|found| found.code == ViolationCode::IdentityNotShared),
        "{found:#?}"
    );
}

/// E8, A17: a person kept to a journey who is merged into another, after a shared person
/// named elsewhere was merged into them, is checked as the person they became.
#[test]
fn a_keep_is_checked_on_the_person_it_was_merged_into() {
    let name =
        |who: &str| format!("- op: answer\n  decision: n_who\n  value: {{identity: {who}}}\n");
    let records = with_kept(&with_kept(&world(), "who_a", OWN), "who_b", OWN);
    let records = accepted(&records, &on(OTHER), &name(RHEA));
    let patch = format!(
        "- op: edit_identity\n  identity: {{key: who_a, name: A}}\n\
         - op: merge_identities\n  survivor: who_a\n  merged: [{RHEA}]\n  journeys: {{{OTHER}: {}, {OWN}: {}}}\n\
         - op: edit_identity\n  identity: {{key: who_a, name: A, journey: {OWN}}}\n\
         - op: merge_identities\n  survivor: who_b\n  merged: [who_a]\n  journeys: {{{OTHER}: {}, {OWN}: {}}}\n",
        journey_revision(&records, OTHER),
        journey_revision(&records, OWN),
        journey_revision(&records, OTHER),
        journey_revision(&records, OWN)
    );
    let found = violations(apply(&records, "deployment", &patch));
    assert!(
        found
            .iter()
            .any(|found| found.code == ViolationCode::IdentityNotShared),
        "{found:#?}"
    );
}

/// E8, H3: creating an identity with an email already held by another journey's kept person
/// returns `EmailTaken` naming that person and their journey's title (when loaded) or falling
/// back to "another journey", never printing raw keys or journey ids.
#[test]
fn cross_journey_email_collision_names_the_kept_person_and_journey() {
    let records = accepted(
        &world(),
        "deployment",
        &format!(
            "- op: create_identity\n  identity: {{key: who_zzz, name: Sam Lee, emails: [sam@bakeoff.example], journey: {OWN}}}\n"
        ),
    );
    let own_title = records.journeys[&OWN.parse().unwrap()]
        .header
        .name
        .as_str()
        .to_owned();
    // A key sorting before `who_zzz` still reports the collision on the newly written identity.
    let collide = format!(
        "- op: create_identity\n  identity: {{key: who_aaa, name: Sam Other, emails: [sam@bakeoff.example], journey: {OTHER}}}\n"
    );
    let found = violations(apply(&records, &on(OTHER), &collide));
    assert_eq!(found.len(), 1, "{found:#?}");
    assert_eq!(found[0].code, ViolationCode::EmailTaken);
    assert_eq!(
        found[0].at.subject,
        Some(Subject::Identity("who_aaa".parse().unwrap()))
    );
    assert!(
        found[0].message.contains("sam@bakeoff.example"),
        "{}",
        found[0].message
    );
    assert!(found[0].message.contains("Sam Lee"), "{}", found[0].message);
    assert!(
        found[0].message.contains(&own_title),
        "expected journey title {own_title:?} in: {}",
        found[0].message
    );
    assert!(!found[0].message.contains("who_"), "{}", found[0].message);
    assert!(!found[0].message.contains(OWN), "{}", found[0].message);

    // Without the other journey loaded, the message still names the person and never prints an id.
    let mut without_own = records.clone();
    without_own.journeys.remove(&OWN.parse().unwrap());
    let found = violations(apply(&without_own, &on(OTHER), &collide));
    assert_eq!(found.len(), 1, "{found:#?}");
    assert_eq!(found[0].code, ViolationCode::EmailTaken);
    assert!(found[0].message.contains("Sam Lee"), "{}", found[0].message);
    assert!(
        found[0].message.contains("only in another journey"),
        "{}",
        found[0].message
    );
    assert!(!found[0].message.contains("who_"), "{}", found[0].message);
    assert!(!found[0].message.contains(OWN), "{}", found[0].message);
}
