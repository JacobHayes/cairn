//! Save as route (B8): a journey saved as a route, published, and created again reproduces
//! its structure by key; each participation mapping; a retired key is named.
#![cfg(test)]

use crate::engine::support;

use cairn_engine::{Records, candidate, destination_after, preview, save_as_route};
use cairn_schema::{
    DestinationAfter, Domain, Graph, ParticipationMapping, ParticipationSource, ProposalDraft,
    ReviewItem,
};

const SAVED: &str = "vendor-saved";

fn journey_id() -> cairn_schema::JourneyId {
    "j_vendor_eval".parse().unwrap()
}

fn save(records: &Records) -> ProposalDraft {
    save_as_route(
        records,
        &journey_id(),
        &SAVED.parse().unwrap(),
        Some(&"Vendor evaluation, as run".parse().unwrap()),
        &support::fixed_inputs(),
    )
    .unwrap()
}

/// The draft with every participation mapped as `mapping` says.
fn mapped(draft: &ProposalDraft, mapping: &ParticipationMapping) -> ProposalDraft {
    let items = draft.items.as_slice().iter().map(|item| match item {
        ReviewItem::Participation { identity, uses, .. } => ReviewItem::Participation {
            identity: identity.clone(),
            uses: uses.clone(),
            mapping: Some(mapping.clone()),
        },
        other => other.clone(),
    });
    ProposalDraft {
        items: cairn_schema::BoundedVec::new(items.collect()).unwrap(),
        ..draft.clone()
    }
}

/// Applies the saved route's proposal, which publishes version 1, and creates `journey` from it.
fn saved_and_created(records: &Records, draft: &ProposalDraft, journey: &str) -> Records {
    let destination = format!("{{route: {SAVED}}}");
    let proposed = support::propose(records, "pr_save", &destination, draft);
    let applied = support::apply_proposal(&proposed, "pr_save")
        .unwrap_or_else(|rejection| panic!("{rejection:#?}"));
    support::accepted_to(
        applied.records(),
        &format!("{{journey: {journey}}}"),
        &format!("- op: create_journey\n  name: Again\n  from: {{route: {SAVED}, version: 1}}\n"),
    )
}

/// B8, B1: the finished vendor evaluation saved as a route, published, and created again:
/// every node comes back with its key and structure, and none of its state.
#[test]
fn a_saved_journey_creates_its_structure_again() {
    let records = support::finished("vendor-evaluation");
    let draft = save(&records);
    let after = saved_and_created(&records, &draft, "j_again");
    let original = support::vendor_graph(&records);
    let again = &after.journeys[&"j_again".parse().unwrap()].graph;
    assert_eq!(again.nodes, original.nodes);
    assert_eq!(again.roles, original.roles);
    assert!(again.state.answers.is_empty() && again.state.pins.is_empty());
}

/// The graph the proposal's candidate leaves in its destination: a journey's, or a route's latest version.
fn graph_after(records: &Records, destination: &Domain, draft: &ProposalDraft) -> Graph {
    let candidate = candidate(records, destination, draft, &support::fixed_inputs());
    let after = candidate.after.expect("a valid candidate");
    match destination_after(&after, destination, &support::derive_inputs_of(records)) {
        DestinationAfter::Journey { document } => document.journey.graph,
        DestinationAfter::Route { latest, .. } => latest.expect("the version it publishes").graph,
        other @ (DestinationAfter::Deployment { .. } | DestinationAfter::Absent) => {
            panic!("a graph destination, not {other:?}")
        }
    }
}

/// B8: each mapping choice for an explicit identity, as the preview of the saved route
/// shows it: dropped, mapped to a role, to a new role, or to the default owner's role.
#[test]
fn each_participation_mapping() {
    let records = support::accepted_on(
        &support::vendor_after(2),
        "j_vendor_eval",
        "- op: add_node\n  node: {key: n_local, id: local, kind: action, title: Local, participations: {k_owner: [who_k3d7qm2xw5tn6pfa]}}\n",
    );
    let draft = save(&records);
    let blocked = preview(
        &records,
        &Domain::Route(SAVED.parse().unwrap()),
        &draft,
        &support::fixed_inputs(),
        &support::derive_inputs_of(&records),
    );
    assert_eq!(blocked.unresolved.len(), 1, "the identity needs a choice");
    let lead = || "r_lead".parse().unwrap();
    let cases = [
        (ParticipationMapping::Drop, None),
        (
            ParticipationMapping::Role("r_eval_owner".parse().unwrap()),
            Some("r_eval_owner"),
        ),
        (
            ParticipationMapping::NewRole(cairn_schema::Role {
                key: lead(),
                id: "lead".parse().unwrap(),
                title: None,
                multi: false,
                includes: cairn_schema::BoundedSet::default(),
            }),
            Some("r_lead"),
        ),
        (ParticipationMapping::DefaultOwner, Some("r_eval_owner")),
    ];
    for (mapping, role) in cases {
        let shown = preview(
            &records,
            &Domain::Route(SAVED.parse().unwrap()),
            &mapped(&draft, &mapping),
            &support::fixed_inputs(),
            &support::derive_inputs_of(&records),
        );
        assert!(
            shown.unresolved.is_empty() && shown.violations.is_empty(),
            "{mapping:?}: {shown:#?}"
        );
        let graph = graph_after(
            &records,
            &Domain::Route(SAVED.parse().unwrap()),
            &mapped(&draft, &mapping),
        );
        let owner = graph
            .nodes
            .get(&support::key("n_local"))
            .unwrap()
            .participations
            .as_map()
            .values()
            .next()
            .cloned();
        assert_eq!(
            owner,
            role.map(|role| ParticipationSource::Role(role.parse().unwrap())),
            "{mapping:?}"
        );
    }
}

/// Invariants, B8: a journey behind its route that still uses a role the latest version
/// retired cannot be saved as the route's next draft; the proposal says which key, why, and
/// to upgrade the journey first.
#[test]
fn saving_a_journey_behind_its_route_names_the_retired_keys() {
    let mut target = support::vendor_v2();
    target.roles.remove(&"r_findings_reviewer".parse().unwrap());
    target
        .retired_keys
        .roles
        .insert("r_findings_reviewer".parse().unwrap());
    let records = support::publish_vendor(&support::vendor_after(1), target);
    let draft = save_as_route(
        &records,
        &journey_id(),
        &"vendor-evaluation".parse().unwrap(),
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    let explained: Vec<&cairn_schema::Violation> = draft
        .items
        .as_slice()
        .iter()
        .filter_map(|item| match item {
            ReviewItem::Violation { violation }
                if violation.at.subject
                    == Some(cairn_schema::Subject::Role(
                        "r_findings_reviewer".parse().unwrap(),
                    )) =>
            {
                Some(violation)
            }
            _ => None,
        })
        .collect();
    let [violation] = explained[..] else {
        panic!("{:#?}", draft.items)
    };
    assert_eq!(
        violation.code,
        cairn_schema::ViolationCode::RetiredKeyReused
    );
    let latest = records
        .routes
        .get(&"vendor-evaluation".parse().unwrap())
        .and_then(|route| route.versions.iter().next_back().copied())
        .unwrap();
    assert!(
        violation.message.contains(&latest.to_string()),
        "the remedy names the latest version: {}",
        violation.message
    );
}

/// E8, B8: the finished bake-off, whose judges are kept to it, saved as a route names no
/// identity once its participations are dropped, and the draft publishes. A person kept to a
/// journey can only be dropped or mapped to a role on the way, so the route never names one.
#[test]
fn a_kept_person_never_reaches_a_saved_route() {
    let kept = "who_m4s8zc3vqx5hpa7e";
    let records = support::accepted_on(
        &support::finished("bake-off"),
        "j_bakeoff",
        &format!(
            "- op: add_node\n  node: {{key: n_local, id: local, kind: action, title: Local, participations: {{k_judge: [{kept}]}}}}\n"
        ),
    );
    let journey = "j_bakeoff".parse().unwrap();
    let draft = save_as_route(
        &records,
        &journey,
        &SAVED.parse().unwrap(),
        Some(&"Bake-off, as run".parse().unwrap()),
        &support::fixed_inputs(),
    )
    .unwrap();
    let blocked = preview(
        &records,
        &Domain::Route(SAVED.parse().unwrap()),
        &draft,
        &support::fixed_inputs(),
        &support::derive_inputs_of(&records),
    );
    assert_eq!(
        blocked.unresolved.len(),
        2,
        "the kept judge and the shared owner each need a choice: {blocked:#?}"
    );
    let after = saved_and_created(
        &records,
        &mapped(&draft, &ParticipationMapping::Drop),
        "j_again",
    );
    assert!(
        after
            .versions
            .values()
            .all(|version| version.graph.identity_references().is_empty()),
        "the published route names no identity"
    );
    assert!(!after.versions.is_empty());
}

/// The draft with the node `excluded` set as excluded, and every identity dropped.
fn excluding(draft: &ProposalDraft, node: &cairn_schema::NodeKey) -> ProposalDraft {
    let mut dropped = mapped(draft, &ParticipationMapping::Drop);
    let items = dropped.items.as_slice().iter().map(|item| match item {
        ReviewItem::Exclusion { node: held, .. } if held == node => ReviewItem::Exclusion {
            node: held.clone(),
            excluded: true,
        },
        other => other.clone(),
    });
    dropped.items = cairn_schema::BoundedVec::new(items.collect()).unwrap();
    dropped
}

/// B8: a journey saved back to the route it came from, with a node the route holds excluded,
/// publishes a version without that node and its subtree, though the journey still has it.
#[test]
fn an_excluded_node_the_route_holds_is_left_out_of_its_next_version() {
    let records = support::accepted_on(
        &support::vendor_after(2),
        "j_vendor_eval",
        "- op: add_node\n  node: {key: n_local, id: local, kind: action, title: Local, participations: {k_owner: [who_k3d7qm2xw5tn6pfa]}}\n",
    );
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let destination = Domain::Route(route.clone());
    let draft = save_as_route(
        &records,
        &journey_id(),
        &route,
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    let held = support::latest_graph(&records, "vendor-evaluation");
    // A group with a child: the group goes with its subtree.
    let group = held
        .nodes
        .values()
        .find(|node| {
            held.nodes
                .values()
                .any(|child| child.parent.as_ref() == Some(&node.key))
        })
        .expect("a node with children")
        .key
        .clone();
    let before = graph_after(
        &records,
        &destination,
        &mapped(&draft, &ParticipationMapping::Drop),
    );
    assert!(before.nodes.get(&group).is_some(), "kept when not excluded");
    let excluded = excluding(&draft, &group);
    let shown = preview(
        &records,
        &destination,
        &excluded,
        &support::fixed_inputs(),
        &support::derive_inputs_of(&records),
    );
    assert!(shown.violations.is_empty(), "{shown:#?}");
    let after = graph_after(&records, &destination, &excluded);
    assert!(
        after.nodes.get(&group).is_none(),
        "the excluded group is out"
    );
    assert!(
        after
            .nodes
            .values()
            .all(|node| node.parent.as_ref() != Some(&group)),
        "and so is its subtree"
    );
    assert!(
        after.retired_keys.nodes.contains(&group),
        "its key is retired"
    );
    // The same choice applies, as the apply of the proposal rather than its preview.
    let proposed = support::propose(
        &records,
        "pr_save_back",
        "{route: vendor-evaluation}",
        &excluded,
    );
    let applied = support::apply_proposal(&proposed, "pr_save_back")
        .unwrap_or_else(|rejection| panic!("{rejection:#?}"));
    assert_eq!(
        support::latest_graph(applied.records(), "vendor-evaluation"),
        after
    );
}

/// B8: saving back to a route whose default owner the journey shares leaves the owner unchanged
/// in the plan, and an identity can still be mapped to it.
#[test]
fn an_identity_maps_to_the_default_owner_a_route_already_has() {
    let records = support::accepted_on(
        &support::vendor_after(2),
        "j_vendor_eval",
        "- op: add_node\n  node: {key: n_local, id: local, kind: action, title: Local, participations: {k_owner: [who_k3d7qm2xw5tn6pfa]}}\n",
    );
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let draft = save_as_route(
        &records,
        &journey_id(),
        &route,
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    assert!(
        !draft
            .mutations
            .as_slice()
            .iter()
            .any(|mutation| matches!(mutation, cairn_schema::Mutation::SetDefaultOwner { .. })),
        "the owner is unchanged, so the plan does not set it"
    );
    let shown = preview(
        &records,
        &Domain::Route(route),
        &mapped(&draft, &ParticipationMapping::DefaultOwner),
        &support::fixed_inputs(),
        &support::derive_inputs_of(&records),
    );
    assert!(shown.unresolved.is_empty(), "{shown:#?}");
}

/// The records with the vendor evaluation's route holding exactly the journey's structure as
/// its next version, so a save back to it plans only what the journey changes afterwards.
fn route_holds_journey(records: &Records) -> Records {
    let mut structure = records.journeys[&journey_id()].graph.clone();
    structure.state = cairn_schema::JourneyState::default();
    support::publish_vendor(records, structure)
}

/// B8: a choice for an explicit identity reaches a node the route already holds with that
/// identity and the save leaves as it is, not only the nodes the save adds or changes.
#[test]
fn a_participation_choice_reaches_a_node_the_route_holds_unchanged() {
    let named = "- op: add_node\n  node: {key: n_local, id: local, kind: action, title: Local, participations: {k_owner: [who_k3d7qm2xw5tn6pfa]}}\n";
    let records = support::accepted_on(&support::vendor_after(2), "j_vendor_eval", named);
    let records = route_holds_journey(&records);
    let records = support::accepted_on(
        &records,
        "j_vendor_eval",
        "- op: add_node\n  node: {key: n_extra, id: extra, kind: action, title: Extra}\n",
    );
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let draft = save_as_route(
        &records,
        &journey_id(),
        &route,
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    assert!(
        !draft.mutations.as_slice().iter().any(|mutation| matches!(
            mutation,
            cairn_schema::Mutation::ReplaceNode { node } if node.key == support::key("n_local")
        )),
        "the save does not change the held node"
    );
    let dropped = mapped(&draft, &ParticipationMapping::Drop);
    let destination = Domain::Route(route);
    let shown = preview(
        &records,
        &destination,
        &dropped,
        &support::fixed_inputs(),
        &support::derive_inputs_of(&records),
    );
    assert!(shown.violations.is_empty(), "{shown:#?}");
    let after = graph_after(&records, &destination, &dropped);
    assert!(after.nodes.get(&support::key("n_extra")).is_some());
    assert!(
        after.identity_references().is_empty(),
        "no node of the route names the dropped person: {:?}",
        after.identity_references()
    );
}

/// B8: excluding a group leaves out a node the save adds to an unchanged group inside it.
#[test]
fn an_exclusion_reaches_a_new_node_under_an_unchanged_inner_group() {
    let groups = support::add_nodes(&[
        "{key: n_outer, id: outer, kind: group, title: Outer}",
        "{key: n_inner, id: inner, kind: group, title: Inner, parent: n_outer}",
    ]);
    let records = support::accepted_on(&support::vendor_after(2), "j_vendor_eval", &groups);
    let records = route_holds_journey(&records);
    let records = support::accepted_on(
        &records,
        "j_vendor_eval",
        &support::add_nodes(&["{key: n_new, id: new, kind: action, title: New, parent: n_inner}"]),
    );
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let draft = save_as_route(
        &records,
        &journey_id(),
        &route,
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    let excluded = excluding(&draft, &support::key("n_outer"));
    let destination = Domain::Route(route);
    let shown = preview(
        &records,
        &destination,
        &excluded,
        &support::fixed_inputs(),
        &support::derive_inputs_of(&records),
    );
    assert!(shown.violations.is_empty(), "{shown:#?}");
    let after = graph_after(&records, &destination, &excluded);
    for key in ["n_outer", "n_inner", "n_new"] {
        assert!(
            after.nodes.get(&support::key(key)).is_none(),
            "{key} is out"
        );
    }
}

/// B8: the removals an exclusion makes come after the replacements the save makes, whatever
/// else it removes: a node moved out of an excluded group stays, while a role the journey
/// no longer has goes.
#[test]
fn an_exclusion_removes_after_the_replacements_beside_a_removed_role() {
    let setup = "- op: add_role\n  role: {key: r_spare, id: spare}\n";
    let records = support::accepted_on(&support::vendor_after(2), "j_vendor_eval", setup);
    let records = support::accepted_on(
        &records,
        "j_vendor_eval",
        &support::add_nodes(&[
            "{key: n_box, id: box, kind: group, title: Box}",
            "{key: n_kept, id: kept, kind: action, title: Kept, parent: n_box}",
        ]),
    );
    let records = route_holds_journey(&records);
    let records = support::accepted_on(
        &records,
        "j_vendor_eval",
        "- op: remove_role\n  role: r_spare\n\
         - op: replace_node\n  node: {key: n_kept, id: kept, kind: action, title: Kept}\n",
    );
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let draft = save_as_route(
        &records,
        &journey_id(),
        &route,
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    let excluded = excluding(&draft, &support::key("n_box"));
    let destination = Domain::Route(route);
    let shown = preview(
        &records,
        &destination,
        &excluded,
        &support::fixed_inputs(),
        &support::derive_inputs_of(&records),
    );
    assert!(shown.violations.is_empty(), "{shown:#?}");
    let after = graph_after(&records, &destination, &excluded);
    assert!(after.nodes.get(&support::key("n_box")).is_none());
    assert!(after.nodes.get(&support::key("n_kept")).is_some());
    assert!(after.roles.get(&"r_spare".parse().unwrap()).is_none());
}

/// The draft with `mutations`, written as YAML, after its own: what a person editing the
/// proposal in the route editor adds.
fn extended_by(draft: &ProposalDraft, mutations: &str) -> ProposalDraft {
    let added: Vec<cairn_schema::Mutation> = cairn_schema::from_yaml(mutations).unwrap();
    let all = draft.mutations.as_slice().iter().cloned().chain(added);
    ProposalDraft {
        mutations: cairn_schema::BoundedVec::new(all.collect()).unwrap(),
        ..draft.clone()
    }
}

/// B8, I6: a title edit made to a node the route holds, after its identity is dropped, stays:
/// the choice rewrites the node's participations and nothing else of it.
#[test]
fn a_field_edit_survives_the_choice_that_reaches_the_same_held_node() {
    let named = "- op: add_node\n  node: {key: n_local, id: local, kind: action, title: Local, participations: {k_owner: [who_k3d7qm2xw5tn6pfa]}}\n";
    let records = support::accepted_on(&support::vendor_after(2), "j_vendor_eval", named);
    let records = route_holds_journey(&records);
    let records = support::accepted_on(
        &records,
        "j_vendor_eval",
        "- op: add_node\n  node: {key: n_extra, id: extra, kind: action, title: Extra}\n",
    );
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let draft = save_as_route(
        &records,
        &journey_id(),
        &route,
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    let edited = extended_by(
        &mapped(&draft, &ParticipationMapping::Drop),
        "- op: set_node_field\n  node: n_local\n  value: {title: Renamed}\n",
    );
    let after = graph_after(&records, &Domain::Route(route), &edited);
    let node = after.nodes.get(&support::key("n_local")).unwrap();
    assert_eq!(node.title.to_string(), "Renamed");
    assert!(
        after.identity_references().is_empty(),
        "the dropped person is gone from the node: {:?}",
        after.identity_references()
    );
}

/// B8: excluding a group the save adds leaves out a node the route holds that the journey moved
/// into it, which stays where the route has it otherwise.
#[test]
fn excluding_a_new_group_removes_the_held_node_moved_into_it() {
    let records = support::accepted_on(
        &support::vendor_after(2),
        "j_vendor_eval",
        &support::add_nodes(&["{key: n_loose, id: loose, kind: action, title: Loose}"]),
    );
    let records = route_holds_journey(&records);
    let records = support::accepted_on(
        &records,
        "j_vendor_eval",
        &format!(
            "{}- op: set_node_field\n  node: n_loose\n  value: {{parent: n_wrap}}\n",
            support::add_nodes(&["{key: n_wrap, id: wrap, kind: group, title: Wrap}"])
        ),
    );
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let draft = save_as_route(
        &records,
        &journey_id(),
        &route,
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    let excluded = excluding(&draft, &support::key("n_wrap"));
    let destination = Domain::Route(route);
    let shown = preview(
        &records,
        &destination,
        &excluded,
        &support::fixed_inputs(),
        &support::derive_inputs_of(&records),
    );
    assert!(shown.violations.is_empty(), "{shown:#?}");
    let after = graph_after(&records, &destination, &excluded);
    for key in ["n_wrap", "n_loose"] {
        assert!(
            after.nodes.get(&support::key(key)).is_none(),
            "{key} is out"
        );
    }
}

/// B8, I6: an edit to a role a mapping creates, made in the route editor, is the role as it is
/// created, and the proposal still applies.
#[test]
fn an_edit_to_a_role_a_mapping_creates_changes_the_role_it_creates() {
    let records = support::accepted_on(
        &support::vendor_after(2),
        "j_vendor_eval",
        "- op: add_node\n  node: {key: n_local, id: local, kind: action, title: Local, participations: {k_owner: [who_k3d7qm2xw5tn6pfa]}}\n",
    );
    let draft = save(&records);
    let role = cairn_schema::Role {
        key: "r_lead".parse().unwrap(),
        id: "lead".parse().unwrap(),
        title: None,
        multi: false,
        includes: cairn_schema::BoundedSet::default(),
    };
    let created = mapped(&draft, &ParticipationMapping::NewRole(role));
    let edited = extended_by(
        &created,
        "- op: edit_role\n  role: {key: r_lead, id: lead, title: Team lead}\n",
    );
    let destination = Domain::Route(SAVED.parse().unwrap());
    let shown = preview(
        &records,
        &destination,
        &edited,
        &support::fixed_inputs(),
        &support::derive_inputs_of(&records),
    );
    assert!(shown.violations.is_empty(), "{shown:#?}");
    let after = graph_after(&records, &destination, &edited);
    let made = after.roles.get(&"r_lead".parse().unwrap()).unwrap();
    assert_eq!(
        made.title.as_ref().map(ToString::to_string).as_deref(),
        Some("Team lead")
    );
}

/// B8, I6: a participation edit made in the route editor to a node the route holds, after its
/// identity is mapped to a role, is the node's final participation: the mapping does not
/// write over it, though the save adds and replaces no node.
#[test]
fn a_participation_edit_survives_the_mapping_that_reaches_the_same_held_node() {
    let named = "- op: add_node\n  node: {key: n_local, id: local, kind: action, title: Local, participations: {k_owner: [who_k3d7qm2xw5tn6pfa]}}\n";
    let records = support::accepted_on(&support::vendor_after(2), "j_vendor_eval", named);
    let records = route_holds_journey(&records);
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let draft = save_as_route(
        &records,
        &journey_id(),
        &route,
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    let lead = cairn_schema::Role {
        key: "r_lead".parse().unwrap(),
        id: "lead".parse().unwrap(),
        title: None,
        multi: false,
        includes: cairn_schema::BoundedSet::default(),
    };
    let edited = extended_by(
        &mapped(&draft, &ParticipationMapping::NewRole(lead)),
        "- op: set_participation\n  node: n_local\n  kind: k_owner\n  source: r_eval_owner\n",
    );
    let after = graph_after(&records, &Domain::Route(route), &edited);
    let held = after
        .nodes
        .get(&support::key("n_local"))
        .unwrap()
        .participations
        .as_map()
        .values()
        .next()
        .cloned();
    assert_eq!(
        held,
        Some(ParticipationSource::Role("r_eval_owner".parse().unwrap()))
    );
}

/// B8, I6: excluding a group after a node the route holds was moved into it, in the route
/// editor, removes the moved node with it and the proposal still applies.
#[test]
fn excluding_a_new_group_removes_a_held_node_the_editor_moved_into_it() {
    let records = support::accepted_on(
        &support::vendor_after(2),
        "j_vendor_eval",
        &support::add_nodes(&["{key: n_loose, id: loose, kind: action, title: Loose}"]),
    );
    let records = route_holds_journey(&records);
    let records = support::accepted_on(
        &records,
        "j_vendor_eval",
        &support::add_nodes(&["{key: n_wrap, id: wrap, kind: group, title: Wrap}"]),
    );
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let draft = save_as_route(
        &records,
        &journey_id(),
        &route,
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    let moved = extended_by(
        &draft,
        "- op: set_node_field\n  node: n_loose\n  value: {parent: n_wrap}\n",
    );
    let excluded = excluding(&moved, &support::key("n_wrap"));
    let destination = Domain::Route(route);
    let shown = preview(
        &records,
        &destination,
        &excluded,
        &support::fixed_inputs(),
        &support::derive_inputs_of(&records),
    );
    assert!(shown.violations.is_empty(), "{shown:#?}");
    let after = graph_after(&records, &destination, &excluded);
    for key in ["n_wrap", "n_loose"] {
        assert!(
            after.nodes.get(&support::key(key)).is_none(),
            "{key} is out"
        );
    }
}

/// B8: a node the route holds that names two people mapped to different roles blocks the save
/// until it is excluded; excluded, it goes with its participations and blocks nothing.
#[test]
fn excluding_a_held_node_drops_the_mixed_mapping_it_named() {
    let named = "- op: add_node\n  node: {key: n_local, id: local, kind: action, title: Local, participations: {k_informed: [who_k3d7qm2xw5tn6pfa, who_d4m6uk2eqf5rbhzs]}}\n";
    let records = support::accepted_on(&support::vendor_after(2), "j_vendor_eval", named);
    let records = route_holds_journey(&records);
    let route: cairn_schema::RouteId = "vendor-evaluation".parse().unwrap();
    let draft = save_as_route(
        &records,
        &journey_id(),
        &route,
        None,
        &support::fixed_inputs(),
    )
    .unwrap();
    let local = support::key("n_local");
    let items = draft.items.as_slice().iter().map(|item| match item {
        ReviewItem::Participation { identity, uses, .. } => ReviewItem::Participation {
            identity: identity.clone(),
            uses: uses.clone(),
            mapping: Some(ParticipationMapping::Role(
                if identity.as_str() == "who_k3d7qm2xw5tn6pfa" {
                    "r_eval_owner"
                } else {
                    "r_stakeholders"
                }
                .parse()
                .unwrap(),
            )),
        },
        other => other.clone(),
    });
    let split = ProposalDraft {
        items: cairn_schema::BoundedVec::new(items.collect()).unwrap(),
        ..draft.clone()
    };
    let destination = Domain::Route(route);
    let shown = |draft: &ProposalDraft| {
        preview(
            &records,
            &destination,
            draft,
            &support::fixed_inputs(),
            &support::derive_inputs_of(&records),
        )
    };
    assert!(
        !shown(&split).unresolved.is_empty(),
        "two roles for one participation block"
    );
    let mut excluded = split.clone();
    let items = excluded.items.as_slice().iter().map(|item| match item {
        ReviewItem::Exclusion { node, .. } if *node == local => ReviewItem::Exclusion {
            node: node.clone(),
            excluded: true,
        },
        other => other.clone(),
    });
    excluded.items = cairn_schema::BoundedVec::new(items.collect()).unwrap();
    let preview = shown(&excluded);
    assert!(preview.unresolved.is_empty(), "{preview:#?}");
    assert!(preview.violations.is_empty(), "{preview:#?}");
    let after = graph_after(&records, &destination, &excluded);
    assert!(after.nodes.get(&local).is_none());
}
