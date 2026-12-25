//! Route files and save as route through the service, over the memory and SQLite stores alike
//! (A13, B8, C14, I6, I7; Journey durability, Portable data).
#![cfg(test)]

use crate::service::support;

use std::collections::BTreeMap;
use std::sync::Arc;

use cairn_schema::{
    AgentRow, AnswerValue, Date, DisplayState, Domain, JourneyId, ListQuery, NodeKey,
    ParticipationMapping, Proposal, ProposalDraft, ProposalId, Rejection, ReviewItem, Revision,
    RouteId, VersionNumber, ViolationCode, When,
};
use cairn_service::{Call, ProposalWritten, RouteTrial, Service, Written};
use cairn_store::{JourneyQuery, Store};

use support::{
    Drafts, agent_call, applied, call, domain, patch, publish_fixture_route, rejected,
    service_over, vendor_after,
};

/// Runs each case once over a fresh memory store and once over a fresh SQLite store.
macro_rules! on_both_stores {
    ($($case:ident),* $(,)?) => {
        mod memory {
            $(
                #[test]
                fn $case() {
                    let store = std::sync::Arc::new(cairn_store::MemoryStore::new());
                    crate::service::support::run(super::$case(store));
                }
            )*
        }
        mod sqlite {
            $(
                #[test]
                fn $case() {
                    crate::service::support::run(async {
                        let store = crate::service::support::sqlite_store(crate::service::routes::TMP.as_ref());
                        super::$case(store).await;
                    });
                }
            )*
        }
    };
}

on_both_stores!(
    an_export_imported_back_is_a_proposal_matching_by_path,
    a_resubmitted_import_is_answered_from_its_receipt_for_the_same_file_only,
    a_saved_route_is_applied_once_its_identities_are_mapped_and_an_agent_confirms_it,
    a_journey_saved_as_a_route_is_published_with_its_reviewer_role,
    a_resubmitted_draft_after_the_journey_moved_is_answered_from_its_receipt,
    an_older_export_is_matched_against_the_latest_version,
    a_patch_id_reused_for_another_drafted_request_is_refused,
    an_edited_save_keeps_its_edit_through_a_refresh,
    a_save_that_only_excludes_a_node_publishes_the_route_without_it,
    a_route_trial_drops_ruled_out_branches_and_surfaces_unanswered_conditionals,
    a_route_trial_date_answer_matches_a_real_journey_and_invalid_answers_report_violations,
    a_route_trial_expands_included_routes_when_enabled_by_answers,
);

const AT: &str = "2026-10-30T12:00:00Z";

/// Where the SQLite cases keep their databases: cargo's per-target temporary directory.
const TMP: &str = env!("CARGO_TARGET_TMPDIR");

fn vendor() -> JourneyId {
    "j_vendor_eval".parse().unwrap()
}

fn vendor_route() -> RouteId {
    "vendor-evaluation".parse().unwrap()
}

fn id<T: std::str::FromStr<Err: std::fmt::Debug>>(text: &str) -> T {
    text.parse().unwrap()
}

fn version(number: u32) -> VersionNumber {
    (1..number).fold(VersionNumber::FIRST, |at, _| at.next())
}

fn revision(at: u32) -> Revision {
    (0..at).fold(Revision::NONE, |at, _| at.next())
}

fn saved(written: ProposalWritten) -> Proposal {
    match written {
        ProposalWritten::Saved { proposal, .. } => proposal,
        other => panic!("expected a saved proposal, got {other:#?}"),
    }
}

fn codes(rejection: &Rejection) -> Vec<ViolationCode> {
    match rejection {
        Rejection::Invalid { violations } => violations.as_slice().iter().map(|v| v.code).collect(),
        other => panic!("expected an invalid rejection, got {other:#?}"),
    }
}

/// The proposal's items with `choose` applied to each.
fn chosen(proposal: &Proposal, mut choose: impl FnMut(&mut ReviewItem)) -> ProposalDraft {
    let mut draft = proposal.draft.clone();
    for item in draft.items.as_mut_slice() {
        choose(item);
    }
    draft
}

/// A13: version 1 exported, its node keys stripped as a hand-written file would have them,
/// and one title changed, imported back through the service is a proposal; applied, it
/// publishes version 2 holding the file's graph with every other node matched to version 1 by
/// path; exported again it is the same file. A resubmitted import is answered from its
/// receipt.
async fn an_export_imported_back_is_a_proposal_matching_by_path(store: Arc<dyn Store>) {
    let (service, _) = service_over(store);
    let seed = publish_fixture_route("vendor-evaluation");
    applied(service.patch(&call("u_author", AT), &domain(seed)).await);
    let route = vendor_route();
    let exported = service
        .export_route(&route, Some(VersionNumber::FIRST))
        .await
        .unwrap()
        .unwrap();
    let mut keyless = exported.clone();
    let first_key = keyless.nodes.as_slice()[0].key.clone().unwrap();
    for node in keyless.nodes.as_mut_slice() {
        node.key = None;
    }
    let before = keyless.nodes.as_slice()[0].title.clone();
    keyless.nodes.as_mut_slice()[0].title = id("A renamed first node");
    let author = call("u_author", AT);
    let import = || service.import_route(&author, id("p_import"), &keyless);
    let unchanged = service
        .import_route(&author, id("p_nothing"), &{
            let mut same = exported.clone();
            for node in same.nodes.as_mut_slice() {
                node.key = None;
            }
            same
        })
        .await;
    assert!(
        matches!(unchanged, Err(cairn_service::ProposeError::Write(_))),
        "a file with no change opens no proposal: {unchanged:?}"
    );
    let written = import().await.unwrap();
    assert!(matches!(written, ProposalWritten::Saved { .. }));
    let proposal = written.proposal_id().clone();
    let resubmitted = import().await.unwrap();
    assert_eq!(resubmitted.proposal_id(), &proposal);
    assert!(matches!(resubmitted, ProposalWritten::AlreadySaved { .. }));
    let held = service.route(&route).await.unwrap().unwrap();
    assert_eq!(held.versions.len(), 1, "an import publishes nothing");
    let destination = Domain::Route(route.clone());
    applied(
        apply(
            &service,
            &author,
            "p_apply_import",
            &destination,
            &proposal,
            1,
        )
        .await,
    );
    let latest = service.export_route(&route, None).await.unwrap().unwrap();
    assert_eq!(latest.extends, Some(VersionNumber::FIRST.next()));
    let renamed = latest
        .nodes
        .as_slice()
        .iter()
        .find(|node| node.key.as_ref() == Some(&first_key))
        .expect("the first node kept its key");
    assert_ne!(renamed.title, before);
    assert_eq!(latest.nodes.len(), exported.nodes.len());
}

/// H5: an import resubmitted after the route moved on (a rename) is answered from its receipt
/// with its proposal; another file under the same patch id, even one that is invalid, and a
/// patch id some other write committed, are refused as reused.
async fn a_resubmitted_import_is_answered_from_its_receipt_for_the_same_file_only(
    store: Arc<dyn Store>,
) {
    let (service, _) = service_over(store);
    let seed = publish_fixture_route("vendor-evaluation");
    applied(service.patch(&call("u_author", AT), &domain(seed)).await);
    let route = vendor_route();
    let mut file = service
        .export_route(&route, Some(VersionNumber::FIRST))
        .await
        .unwrap()
        .unwrap();
    for node in file.nodes.as_mut_slice() {
        node.key = None;
    }
    file.nodes.as_mut_slice()[0].title = id("A renamed first node");
    let author = call("u_author", AT);
    let proposal = service
        .import_route(&author, id("p_import"), &file)
        .await
        .unwrap()
        .proposal_id()
        .clone();
    let at = service.route(&route).await.unwrap().unwrap().revision.get();
    applied(
        service
            .patch(
                &author,
                &domain(patch(
                    "p_rename",
                    "{route: vendor-evaluation}",
                    at,
                    "- op: edit_route\n  name: Renamed route\n",
                )),
            )
            .await,
    );
    let written = service
        .import_route(&author, id("p_import"), &file)
        .await
        .unwrap();
    assert!(
        matches!(&written, ProposalWritten::AlreadySaved { proposal: named, .. } if *named == proposal),
        "{written:#?}"
    );
    let reused = |answer: Result<_, cairn_service::ProposeError>| {
        matches!(
            answer,
            Err(cairn_service::ProposeError::Write(
                cairn_service::WriteError::Rejected(Rejection::PatchIdReused { .. })
            ))
        )
    };
    let mut other = file.clone();
    other.nodes.as_mut_slice()[0].title = id("Another title");
    assert!(reused(
        service.import_route(&author, id("p_import"), &other).await
    ));
    other.extends = Some(version(9));
    assert!(reused(
        service.import_route(&author, id("p_import"), &other).await
    ));
    assert!(reused(
        service.import_route(&author, id("p_rename"), &file).await
    ));
}

/// A11, A13, C14: importing a changed route file drafts a proposal that publishes the next
/// version when applied, leaving the route unchanged until then.
#[test]
fn applying_an_imported_route_proposal_publishes_the_next_version() {
    support::run(async {
        let (service, _) = service_over(Arc::new(cairn_store::MemoryStore::new()));
        let author = call("u_author", AT);
        applied(
            service
                .patch(&author, &domain(publish_fixture_route("vendor-evaluation")))
                .await,
        );
        let route = vendor_route();
        let mut file = service
            .export_route(&route, Some(VersionNumber::FIRST))
            .await
            .unwrap()
            .unwrap();
        file.nodes.as_mut_slice()[0].title = "Renamed step".parse().unwrap();
        let saved = service
            .import_route(&author, id("p_import"), &file)
            .await
            .unwrap();
        let cairn_service::ProposalWritten::Saved { proposal, .. } = saved else {
            panic!("expected saved proposal, got {saved:?}");
        };
        assert!(
            service
                .route_version(&route, version(2))
                .await
                .unwrap()
                .is_none(),
            "importing drafts a proposal and publishes nothing yet"
        );
        let destination = Domain::Route(route.clone());
        applied(
            apply(
                &service,
                &author,
                "p_publish",
                &destination,
                &proposal.id,
                proposal.revision.get(),
            )
            .await,
        );
        let published = service
            .route_version(&route, version(2))
            .await
            .unwrap()
            .expect("applying the proposal publishes version 2");
        assert!(
            published
                .graph
                .nodes
                .values()
                .any(|node| node.title.as_str() == "Renamed step")
        );
    });
}

/// The finished vendor evaluation with a stakeholder named as the findings' reviewer.
async fn finished_with_a_named_reviewer(service: &Service) {
    vendor_after(service, usize::MAX).await;
    let journey = service.journey(&vendor()).await.unwrap().unwrap();
    let named = patch(
        "p_named",
        "{journey: j_vendor_eval}",
        journey.revision.get(),
        "- op: set_participation\n  node: n_findings\n  kind: k_reviewer\n  source: [who_d4m6uk2eqf5rbhzs]\n",
    );
    applied(service.patch(&call("u_lead", AT), &domain(named)).await);
}

fn saving() -> ProposalId {
    id("pr_save")
}

fn saved_route() -> RouteId {
    id("vendor-evaluation-saved")
}

/// The save-as-route proposal `pr_save` drafted by `author`, unchanged.
async fn propose(service: &Service, author: &Call) -> Proposal {
    saved(
        service
            .propose_save_as_route(
                author,
                id("p_propose"),
                &saving(),
                &vendor(),
                &saved_route(),
                &id("Saved evaluation"),
            )
            .await
            .unwrap(),
    )
}

/// `drafted` edited by `author` to drop every explicit identity, at revision 2.
async fn resolve(service: &Service, author: &Call, drafted: &Proposal) {
    let resolved = chosen(drafted, |item| {
        if let ReviewItem::Participation { mapping, .. } = item {
            *mapping = Some(ParticipationMapping::Drop);
        }
    });
    let edited = saved(
        service
            .edit_proposal(
                author,
                id("p_resolve"),
                &Domain::Route(saved_route()),
                &saving(),
                revision(1),
                resolved,
            )
            .await
            .unwrap(),
    );
    assert_eq!(edited.revision, revision(2));
}

/// Applies `proposal` to `destination` as `caller`, reviewed at `reviewed`.
async fn apply(
    service: &Service,
    caller: &Call,
    patch_id: &str,
    destination: &Domain,
    proposal: &ProposalId,
    reviewed: u32,
) -> Result<Written, cairn_service::WriteError> {
    service
        .apply_proposal(
            caller,
            id(patch_id),
            destination,
            proposal,
            revision(reviewed),
            None,
        )
        .await
}

/// B8, C14, I7, H2: a saved route reaches the deployment only as a proposal; its unmapped
/// identity blocks apply, by an agent as by anyone, until a choice is made; applied by the
/// agent, the route exists and its events' user is the confirming user.
async fn a_saved_route_is_applied_once_its_identities_are_mapped_and_an_agent_confirms_it(
    store: Arc<dyn Store>,
) {
    let (service, _) = service_over(store);
    finished_with_a_named_reviewer(&service).await;
    let agent = agent_call("u_lead", "ag_helper", AT);
    let drafted = propose(&service, &agent).await;
    assert_eq!(
        service.route(&saved_route()).await.unwrap(),
        None,
        "nothing changes until it is applied"
    );
    let destination = Domain::Route(saved_route());
    let blocked = rejected(apply(&service, &agent, "p_blocked", &destination, &saving(), 1).await);
    assert!(
        codes(&blocked).contains(&ViolationCode::UnresolvedReviewItem),
        "{blocked:?}"
    );
    resolve(&service, &agent, &drafted).await;
    let review = service
        .preview_proposal(&agent, &destination, &saving())
        .await
        .unwrap();
    assert_eq!(review.preview.unresolved, Vec::new());
    assert_eq!(review.preview.violations, Vec::new());
    applied(apply(&service, &agent, "p_apply", &destination, &saving(), 2).await);
    assert!(service.route(&saved_route()).await.unwrap().is_some());
    let events = service
        .events(&cairn_store::EventQuery {
            patch: Some(id("p_apply")),
            ..cairn_store::EventQuery::default()
        })
        .await
        .unwrap();
    assert_ne!(events.items, [] as [cairn_store::LoggedEvent; 0]);
    for logged in &events.items {
        assert_eq!(logged.event.actor, agent.actor);
        assert_eq!(logged.event.confirming_user, Some(agent.actor.user.clone()));
    }
}

/// B8: the finished journey saved as a new route, with a stakeholder named as the findings' reviewer: the stakeholder is a participation item, mapped to the findings reviewer role;
/// applied and published, the route's findings take their reviewer from that role.
async fn saved_and_published(service: &Service, lead: &Call) -> RouteId {
    finished_with_a_named_reviewer(service).await;
    let route: RouteId = saved_route();
    let save: ProposalId = saving();
    let drafted = propose(service, lead).await;
    let mut mapped_identities = Vec::new();
    let mapped = chosen(&drafted, |item| {
        if let ReviewItem::Participation {
            identity, mapping, ..
        } = item
        {
            mapped_identities.push(identity.to_string());
            *mapping = Some(ParticipationMapping::Role(id("r_findings_reviewer")));
        }
    });
    assert_eq!(
        mapped_identities,
        ["who_d4m6uk2eqf5rbhzs"],
        "each explicit identity is an item"
    );
    let target = Domain::Route(route.clone());
    saved(
        service
            .edit_proposal(lead, id("p_map"), &target, &save, revision(1), mapped)
            .await
            .unwrap(),
    );
    applied(apply(service, lead, "p_apply_save", &target, &save, 2).await);
    let published = service
        .route_version(&route, VersionNumber::FIRST)
        .await
        .unwrap()
        .unwrap();
    let findings = published.graph.nodes.get(&id("n_findings")).unwrap();
    let source = findings.participations.as_map().get(&id("k_reviewer"));
    assert_eq!(
        source,
        Some(&cairn_schema::ParticipationSource::Role(id(
            "r_findings_reviewer"
        )))
    );
    route
}

/// B8: the journey saved as a route and published gives the route a version whose findings
/// take their reviewer from the mapped role.
async fn a_journey_saved_as_a_route_is_published_with_its_reviewer_role(store: Arc<dyn Store>) {
    let (service, _) = service_over(store);
    saved_and_published(&service, &call("u_lead", AT)).await;
}

/// The journey moved by a note, as a second person would.
async fn move_journey(service: &Service, patch_id: &str) {
    let at = service.journey(&vendor()).await.unwrap().unwrap().revision;
    let note = patch(
        patch_id,
        "{journey: j_vendor_eval}",
        at.get(),
        "- op: add_annotation\n  annotation: {key: a_PATCH, note: Meanwhile.}\n"
            .replace("PATCH", patch_id.trim_start_matches("p_"))
            .as_str(),
    );
    applied(service.patch(&call("u_other", AT), &domain(note)).await);
}

/// H5, I6: a proposed save as route, and a refresh of it, resubmitted under their patch ids
/// after the journey moved (so drafting again would give other content) are answered from
/// their receipts; the save resubmitted under a new patch id is the proposal already held; a
/// patch id used for one is refused for the other.
async fn a_resubmitted_draft_after_the_journey_moved_is_answered_from_its_receipt(
    store: Arc<dyn Store>,
) {
    let (service, _) = service_over(store);
    finished_with_a_named_reviewer(&service).await;
    let lead = call("u_lead", AT);
    let proposal = propose(&service, &lead).await;
    move_journey(&service, "p_first").await;
    let again = async |patch_id: &str| {
        service
            .propose_save_as_route(
                &lead,
                id(patch_id),
                &saving(),
                &vendor(),
                &saved_route(),
                &id("Saved evaluation"),
            )
            .await
            .unwrap()
    };
    assert!(matches!(
        again("p_propose").await,
        ProposalWritten::AlreadySaved { .. }
    ));
    assert_eq!(
        again("p_propose_again").await,
        ProposalWritten::Existing { proposal }
    );
    let refresh = async |patch_id: &str| {
        service
            .refresh_proposal(
                &lead,
                id(patch_id),
                &Domain::Route(saved_route()),
                &saving(),
                revision(1),
            )
            .await
    };
    let refreshed = saved(refresh("p_refresh").await.unwrap());
    move_journey(&service, "p_second").await;
    assert!(matches!(
        refresh("p_refresh").await.unwrap(),
        ProposalWritten::AlreadySaved { receipt, .. } if receipt.revision == refreshed.revision
    ));
    let reused = refresh("p_propose").await;
    assert!(
        matches!(
            reused,
            Err(cairn_service::ProposeError::Write(
                cairn_service::WriteError::Rejected(Rejection::PatchIdReused { .. })
            ))
        ),
        "{reused:?}"
    );
}

/// A13, Invariants (keys are never reused): an import is matched against the route's latest
/// version, so an export of an older version, its keys stripped, is matched against the latest:
/// a node the latest removed (and retired) is new, never its old key back. Resubmitted after
/// the proposal is applied, the import is answered from its receipt.
async fn an_older_export_is_matched_against_the_latest_version(store: Arc<dyn Store>) {
    let (service, _) = service_over(store);
    let author = call("u_author", AT);
    let first = patch(
        "p_v1",
        "{route: r_one}",
        0,
        "- op: create_route\n  name: One\n- op: add_node\n  node: {key: n_a, id: a, kind: action, title: A}\n- op: add_node\n  node: {key: n_b, id: b, kind: action, title: B}\n",
    );
    applied(service.patch(&author, &domain(first)).await);
    let route: RouteId = id("r_one");
    let at = service.route(&route).await.unwrap().unwrap().revision.get();
    let second = patch(
        "p_v2",
        "{route: r_one}",
        at,
        "- op: remove_node\n  removal: {node: n_b}\n",
    );
    applied(service.patch(&author, &domain(second)).await);
    let mut file = service
        .export_route(&route, Some(version(1)))
        .await
        .unwrap()
        .unwrap();
    for node in file.nodes.as_mut_slice() {
        node.key = None;
    }
    let import = async || service.import_route(&author, id("p_import"), &file).await;
    let proposal = import().await.unwrap().proposal_id().clone();
    let destination = Domain::Route(route.clone());
    applied(
        apply(
            &service,
            &author,
            "p_apply_import",
            &destination,
            &proposal,
            1,
        )
        .await,
    );
    let latest = service
        .route_version(&route, version(3))
        .await
        .unwrap()
        .unwrap();
    let keys: Vec<String> = latest
        .graph
        .nodes
        .as_map()
        .keys()
        .map(ToString::to_string)
        .collect();
    assert_eq!(
        keys.iter().filter(|key| *key == "n_b").count(),
        0,
        "a retired key came back"
    );
    assert!(keys.contains(&"n_a".to_owned()), "{keys:?}");
    let resubmitted = import().await.unwrap();
    assert_eq!(resubmitted.proposal_id(), &proposal);
    assert!(matches!(resubmitted, ProposalWritten::AlreadySaved { .. }));
}

/// H5: a patch id that drafted one proposal is refused for any other request: a save under
/// another route name, another author's draft, a refresh, or (once applied) a refresh under
/// the apply's patch id; and a proposal id held for one save does not answer a request for
/// another.
async fn a_patch_id_reused_for_another_drafted_request_is_refused(store: Arc<dyn Store>) {
    let (service, _) = service_over(store);
    finished_with_a_named_reviewer(&service).await;
    let lead = call("u_lead", AT);
    let drafted = propose(&service, &lead).await;
    let reused = |answer: Result<ProposalWritten, cairn_service::ProposeError>| {
        assert!(
            matches!(
                answer,
                Err(cairn_service::ProposeError::Write(
                    cairn_service::WriteError::Rejected(Rejection::PatchIdReused { .. })
                ))
            ),
            "{answer:?}"
        );
    };
    let save_as = async |caller: &Call, patch_id: &str, route: &str| {
        service
            .propose_save_as_route(
                caller,
                id(patch_id),
                &saving(),
                &vendor(),
                &id(route),
                &id("Saved evaluation"),
            )
            .await
    };
    reused(save_as(&lead, "p_propose", "another-saved").await);
    reused(save_as(&call("u_other", AT), "p_propose", "vendor-evaluation-saved").await);
    let destination = Domain::Route(saved_route());
    reused(
        service
            .refresh_proposal(
                &lead,
                id("p_propose"),
                &destination,
                &saving(),
                Revision::NONE,
            )
            .await,
    );
    let elsewhere = save_as(&lead, "p_propose_other", "another-saved").await;
    assert!(
        !matches!(elsewhere, Ok(ProposalWritten::Existing { .. })),
        "{elsewhere:?}"
    );
    resolve(&service, &lead, &drafted).await;
    applied(apply(&service, &lead, "p_apply", &destination, &saving(), 2).await);
    reused(
        service
            .refresh_proposal(&lead, id("p_apply"), &destination, &saving(), revision(2))
            .await,
    );
}

/// Whether `proposal` says it was saved from a journey and has been edited since.
fn names_its_journey(proposal: &Proposal) -> bool {
    proposal
        .draft
        .items
        .as_slice()
        .iter()
        .any(|item| matches!(item, ReviewItem::SavedFrom { edited: true, .. }))
}

/// I6: a saved route takes edits like any proposal. Edited, it is no longer the journey's
/// structure, so a refresh keeps what it holds instead of drafting the save again, and it
/// still names the journey it came from.
async fn an_edited_save_keeps_its_edit_through_a_refresh(store: Arc<dyn Store>) {
    let (service, _) = service_over(store);
    finished_with_a_named_reviewer(&service).await;
    let lead = call("u_lead", AT);
    let drafted = propose(&service, &lead).await;
    assert!(
        drafted
            .draft
            .items
            .as_slice()
            .iter()
            .any(|item| matches!(item, ReviewItem::SavedFrom { .. }))
    );
    let extra = patch(
        "p_extra",
        "{route: vendor-evaluation-saved}",
        0,
        "- op: add_node\n  node: {key: n_extra, id: extra, kind: action, title: Extra}\n",
    );
    let proposing = cairn_service::Proposing::named(Some(saving()), Some(revision(1)))
        .unwrap()
        .unwrap();
    let edited = saved(
        service
            .propose(&lead, &domain(extra), &proposing)
            .await
            .unwrap(),
    );
    assert!(
        names_its_journey(&edited),
        "an edited save still names its journey"
    );
    move_journey(&service, "p_moved").await;
    let refreshed = saved(
        service
            .refresh_proposal(
                &lead,
                id("p_refresh_edited"),
                &Domain::Route(saved_route()),
                &saving(),
                edited.revision,
            )
            .await
            .unwrap(),
    );
    let added = |proposal: &Proposal| {
        proposal
            .draft
            .mutations
            .as_slice()
            .iter()
            .any(|mutation| matches!(mutation, cairn_schema::Mutation::AddNode { node } if node.key.as_str() == "n_extra"))
    };
    assert!(added(&refreshed), "the edit survives the refresh");
    assert!(
        names_its_journey(&refreshed),
        "the refreshed proposal still names its journey"
    );
    assert_eq!(
        refreshed.draft.mutations.as_slice().len(),
        edited.draft.mutations.as_slice().len(),
        "the save was not drafted again"
    );
}

/// Seeds `r_back` (with `n_keep` and `n_drop`) and a journey `j_back` started from its v1.
async fn seed_back_route(service: &Service, lead: &Call) -> RouteId {
    let route: RouteId = id("r_back");
    applied(
        service
            .patch(
                lead,
                &domain(patch(
                    "p_back_v1",
                    "{route: r_back}",
                    0,
                    "- op: create_route\n  name: Back\n- op: add_node\n  node: {key: n_keep, id: keep, kind: action, title: Keep}\n- op: add_node\n  node: {key: n_drop, id: drop, kind: action, title: Drop}\n",
                )),
            )
            .await,
    );
    applied(
        service
            .patch(
                lead,
                &domain(patch(
                    "p_back_journey",
                    "{journey: j_back}",
                    0,
                    "- op: create_journey\n  name: Back again\n  from: {route: r_back, version: 1}\n",
                )),
            )
            .await,
    );
    route
}

/// B8, A11: a journey saved back to the route it started from holds the route's structure, so
/// the save drafts no mutation; excluding a node the route holds still publishes the next
/// version without it, since the choice resolves against the route's latest version.
async fn a_save_that_only_excludes_a_node_publishes_the_route_without_it(store: Arc<dyn Store>) {
    let (service, _) = service_over(store);
    let lead = call("u_lead", AT);
    let route = seed_back_route(&service, &lead).await;
    let drafted = saved(
        service
            .propose_save_as_route(
                &lead,
                id("p_back_save"),
                &id("pr_back"),
                &id("j_back"),
                &route,
                &id("Back"),
            )
            .await
            .unwrap(),
    );
    assert_eq!(
        drafted.draft.mutations.as_slice(),
        [] as [cairn_schema::Mutation; 0],
        "the journey holds the route's structure"
    );
    let excluding = chosen(&drafted, |item| {
        if let ReviewItem::Exclusion { node, excluded } = item
            && node.as_str() == "n_drop"
        {
            *excluded = true;
        }
    });
    let destination = Domain::Route(route.clone());
    let edited = saved(
        service
            .edit_proposal(
                &lead,
                id("p_back_exclude"),
                &destination,
                &id("pr_back"),
                drafted.revision,
                excluding,
            )
            .await
            .unwrap(),
    );
    applied(
        apply(
            &service,
            &lead,
            "p_back_apply",
            &destination,
            &id("pr_back"),
            edited.revision.get(),
        )
        .await,
    );
    let published = service
        .route_version(&route, version(2))
        .await
        .unwrap()
        .expect("applying the exclusion publishes version 2");
    let keys: Vec<&str> = published
        .graph
        .nodes
        .as_map()
        .keys()
        .map(cairn_schema::NodeKey::as_str)
        .collect();
    assert_eq!(keys, ["n_keep"]);
}

async fn derived_trial(
    service: &Service,
    answers: &BTreeMap<NodeKey, AnswerValue>,
    start: Date,
) -> (Date, Vec<AgentRow>) {
    let RouteTrial::Derived { start, nodes, .. } = service
        .route_trial(
            &call("u_author", AT),
            &vendor_route(),
            Some(VersionNumber::FIRST),
            answers,
            Some(start),
        )
        .await
        .unwrap()
        .expect("vendor-evaluation v1 exists")
    else {
        panic!("valid answers must derive");
    };
    (start, nodes)
}

fn display_states(rows: &[AgentRow]) -> BTreeMap<NodeKey, DisplayState> {
    rows.iter()
        .map(|row| (row.key.clone(), row.display_state))
        .collect()
}

/// C14, B2, D8: trying `vendor-evaluation` v1 under answers that rule out both Testing
/// branches drops `n_partner_led`, its children, and `n_baseline` to `not_relevant`, leaves
/// no Testing node `conditional`, and makes `n_findings` `ready` or `scheduled`; leaving
/// `n_partner_runs` unanswered while picking a comparison set keeps `n_partner_led` and its
/// children `conditional`, `n_baseline` relevant, and `n_findings` `blocked`.
async fn a_route_trial_drops_ruled_out_branches_and_surfaces_unanswered_conditionals(
    store: Arc<dyn Store>,
) {
    let (service, _) = service_over(store);
    let seed = publish_fixture_route("vendor-evaluation");
    applied(service.patch(&call("u_author", AT), &domain(seed)).await);
    let start: Date = "2026-10-30".parse().unwrap();

    let dropped = BTreeMap::from([
        (id("n_partner_runs"), AnswerValue::Boolean(false)),
        (
            id("n_comparison_set"),
            AnswerValue::SingleChoice(id("none")),
        ),
    ]);
    let (derived_start, nodes) = derived_trial(&service, &dropped, start).await;
    assert_eq!(derived_start, start);
    let states = display_states(&nodes);
    for key in [
        "n_partner_led",
        "n_criteria",
        "n_partner_results",
        "n_baseline",
    ] {
        assert_eq!(
            states[&id(key)],
            DisplayState::NotRelevant,
            "{key} should be ruled out"
        );
    }
    assert!(matches!(
        states[&id("n_findings")],
        DisplayState::Ready | DisplayState::Scheduled
    ));
    for key in [
        "n_testing",
        "n_comparison_set",
        "n_baseline",
        "n_partner_led",
        "n_criteria",
        "n_partner_results",
    ] {
        assert_ne!(states[&id(key)], DisplayState::Conditional);
    }

    let unanswered = BTreeMap::from([(
        id("n_comparison_set"),
        AnswerValue::SingleChoice(id("prior-tool")),
    )]);
    let (_, nodes) = derived_trial(&service, &unanswered, start).await;
    let states = display_states(&nodes);
    for key in ["n_partner_led", "n_criteria", "n_partner_results"] {
        assert_eq!(states[&id(key)], DisplayState::Conditional);
    }
    assert!(!matches!(
        states[&id("n_baseline")],
        DisplayState::NotRelevant | DisplayState::Conditional
    ));
    assert_eq!(states[&id("n_findings")], DisplayState::Blocked);
}

/// C14, B2, F2: a date answer on `n_meeting_date` shifts `n_final_report`'s derived due date
/// identically to a real journey created and answered on the same `start` date, while storing
/// nothing; a wrong answer type returns `RouteTrial::Violations` naming the decision.
async fn a_route_trial_date_answer_matches_a_real_journey_and_invalid_answers_report_violations(
    store: Arc<dyn Store>,
) {
    let (service, _) = service_over(store);
    let seed = publish_fixture_route("vendor-evaluation");
    let actor = call("u_author", AT);
    applied(service.patch(&actor, &domain(seed)).await);
    let start: Date = "2026-10-30".parse().unwrap();
    let meeting_date: Date = "2026-12-15".parse().unwrap();

    let dated = BTreeMap::from([(
        id("n_meeting_date"),
        AnswerValue::Date(When::Day(meeting_date)),
    )]);
    let (_, nodes) = derived_trial(&service, &dated, start).await;
    let trial_due = nodes
        .iter()
        .find(|row| row.key == id::<NodeKey>("n_final_report"))
        .expect("n_final_report is in the trial")
        .due;
    assert!(trial_due.is_some());
    assert!(
        service
            .journeys(&JourneyQuery::default())
            .await
            .unwrap()
            .items
            .is_empty(),
        "trying a route must never store a journey"
    );

    let create_and_answer = patch(
        "p_real",
        "{journey: j_real}",
        0,
        "- op: create_journey\n  name: Real\n  from: {route: vendor-evaluation, version: 1}\n\
         - op: answer\n  decision: n_meeting_date\n  value: {date: 2026-12-15}\n",
    );
    applied(service.patch(&actor, &domain(create_and_answer)).await);
    let real_list = service
        .list(&actor, &id("j_real"), &ListQuery::default())
        .await
        .unwrap()
        .value;
    let real_due = real_list
        .rows
        .iter()
        .find(|row| row.key == id::<NodeKey>("n_final_report"))
        .map(AgentRow::of)
        .expect("n_final_report is in the real journey")
        .due;
    assert_eq!(trial_due, real_due);

    let wrong = BTreeMap::from([(id("n_who_owns"), AnswerValue::Boolean(true))]);
    let RouteTrial::Violations(violations) = service
        .route_trial(
            &actor,
            &vendor_route(),
            Some(VersionNumber::FIRST),
            &wrong,
            Some(start),
        )
        .await
        .unwrap()
        .expect("vendor-evaluation v1 exists")
    else {
        panic!("wrong answer type must return violations");
    };
    assert!(
        violations
            .iter()
            .any(|v| v.at.subject == Some(cairn_schema::Subject::Node(id("n_who_owns")))),
        "violations must name n_who_owns: {violations:#?}"
    );
}

/// C14, A21: trialing `product-launch` with `handles-personal-data: true` loads and expands the
/// included `security-review` route so its copied nodes derive as ready/conditional, while
/// `handles-personal-data: false` marks them `not_relevant` and stores no journey.
async fn a_route_trial_expands_included_routes_when_enabled_by_answers(store: Arc<dyn Store>) {
    let (service, _) = service_over(store);
    let actor = call("u_author", AT);
    applied(
        service
            .patch(&actor, &domain(publish_fixture_route("security-review")))
            .await,
    );
    applied(
        service
            .patch(&actor, &domain(publish_fixture_route("product-launch")))
            .await,
    );
    let route: RouteId = id("product-launch");
    let start: Date = "2026-10-30".parse().unwrap();

    let enabled = BTreeMap::from([(id("n_handles_personal_data"), AnswerValue::Boolean(true))]);
    let RouteTrial::Derived { nodes, .. } = service
        .route_trial(
            &actor,
            &route,
            Some(VersionNumber::FIRST),
            &enabled,
            Some(start),
        )
        .await
        .unwrap()
        .expect("product-launch v1 exists")
    else {
        panic!("trial with handles-personal-data = true must derive cleanly");
    };
    let sensitivity = nodes
        .iter()
        .find(|row| row.title.as_str() == "Data sensitivity")
        .expect("included security-review/sensitivity must expand in trial");
    assert_eq!(sensitivity.display_state, DisplayState::Ready);
    let threat_model = nodes
        .iter()
        .find(|row| row.title.as_str() == "Threat model")
        .expect("included security-review/threat-model must expand in trial");
    assert_eq!(threat_model.display_state, DisplayState::Conditional);

    let disabled = BTreeMap::from([(id("n_handles_personal_data"), AnswerValue::Boolean(false))]);
    let RouteTrial::Derived { nodes, .. } = service
        .route_trial(
            &actor,
            &route,
            Some(VersionNumber::FIRST),
            &disabled,
            Some(start),
        )
        .await
        .unwrap()
        .expect("product-launch v1 exists")
    else {
        panic!("trial with handles-personal-data = false must derive cleanly");
    };
    let sensitivity = nodes
        .iter()
        .find(|row| row.title.as_str() == "Data sensitivity")
        .expect("included security-review/sensitivity must still be present");
    assert_eq!(sensitivity.display_state, DisplayState::NotRelevant);
    assert!(
        service
            .journeys(&JourneyQuery::default())
            .await
            .unwrap()
            .items
            .is_empty(),
        "trying a route with includes must never store a journey"
    );
}
