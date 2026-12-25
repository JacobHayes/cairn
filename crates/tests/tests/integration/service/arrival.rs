//! A user's arrival (H3): the identity holding one of their verified emails is found, or one
//! is created holding them, and the names people go by follow the identity, then the login.
#![cfg(test)]

use std::future::Future;
use std::sync::Arc;

use cairn_schema::{
    Deployment, Domain, Email, EventType, IdentityKey, KeyAllocator, Rejection, Subject, UserId,
    ViolationCode,
};
use cairn_service::{Service, WriteError};
use cairn_store::{EventQuery, LoginRecord, MemoryStore, PageSize, Store, UserRecord};

use crate::service::support::{
    agent_call, applied, call, domain, patch, run, service_over, sqlite_store,
};

const AT: &str = "2026-10-06T12:00:00Z";

/// Where the SQLite cases keep their databases: cargo's per-target temporary directory.
const TMP: &str = env!("CARGO_TARGET_TMPDIR");

/// Runs a case once over a fresh memory store and once over a fresh SQLite store.
fn on_both<F, Fut>(case: F)
where
    F: Fn(Arc<dyn Store>) -> Fut,
    Fut: Future<Output = ()>,
{
    run(case(Arc::new(MemoryStore::new())));
    run(async {
        case(sqlite_store(TMP.as_ref())).await;
    });
}

/// Key bodies that differ per allocator and per call, standing for random ones.
struct Bodies(&'static str, u32);

impl KeyAllocator for Bodies {
    fn next_body(&mut self, _prefix: &'static str) -> String {
        self.1 += 1;
        format!("{}{}", self.0, self.1)
    }
}

fn email(text: &str) -> Email {
    text.parse().unwrap()
}

/// A user with one login per `(provider, name, emails)`.
async fn sign_up(store: &dyn Store, user: &str, logins: &[(&str, Option<&str>, &[&str])]) {
    let at = AT.parse().unwrap();
    let id: UserId = user.parse().unwrap();
    store
        .put_user(UserRecord {
            id: id.clone(),
            created_at: at,
        })
        .await
        .unwrap();
    for (provider, name, emails) in logins {
        store
            .put_login(LoginRecord {
                provider: provider.parse().unwrap(),
                subject: user.parse().unwrap(),
                user: id.clone(),
                name: name.map(|name| name.parse().unwrap()),
                verified_emails: emails.iter().map(|text| email(text)).collect(),
                linked_at: at,
            })
            .await
            .unwrap();
    }
}

async fn deployment(service: &Service) -> Deployment {
    service.deployment().await.unwrap()
}

async fn arrive(service: &Service, user: &str, tag: &'static str) {
    let mut keys = Bodies(tag, 0);
    service.arrive(&call(user, AT), &mut keys).await.unwrap();
}

/// Seeds the identity `key` holding `emails`, named `name` when given.
async fn seed(service: &Service, key: &str, name: Option<&str>, emails: &[&str]) {
    let name = name.map_or(String::new(), |name| format!(", name: {name}"));
    let list = emails.join(", ");
    let create =
        format!("- op: create_identity\n  identity: {{key: {key}{name}, emails: [{list}]}}\n");
    let at = deployment(service).await.revision.get();
    let seeded = patch(&format!("p_seed_{key}"), "deployment", at, &create);
    applied(service.patch(&call("u_seed", AT), &domain(seeded)).await);
}

#[test]
fn a_user_no_identity_holds_is_given_one_holding_every_verified_email() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        sign_up(
            store.as_ref(),
            "u_ann",
            &[
                ("oidc", Some("Ann Lee"), &["ann@a.example"]),
                ("tailscale", None, &["ann@b.example"]),
            ],
        )
        .await;
        // An agent acting for the user arrives as the user: the create is theirs.
        let mut keys = Bodies("a", 0);
        let acting = agent_call("u_ann", "ag_script", AT);
        service.arrive(&acting, &mut keys).await.unwrap();

        let held = deployment(&service).await;
        let identities: Vec<_> = held.identities.values().collect();
        assert_eq!(identities.len(), 1);
        let name = identities[0].name.as_ref().map(cairn_schema::Title::as_str);
        assert_eq!(name, Some("Ann Lee"));
        let emails: Vec<_> = identities[0].emails.iter().cloned().collect();
        assert_eq!(emails, [email("ann@a.example"), email("ann@b.example")]);

        let query = EventQuery {
            log: Some(Domain::Deployment),
            types: [EventType::IdentityCreated].into(),
            size: PageSize::MAX,
            ..EventQuery::default()
        };
        let events = store.events(&query).await.unwrap().items;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event.actor.agent, None);
        assert_eq!(events[0].event.actor.user.as_str(), "u_ann");

        // The next request finds the identity it made.
        let revision = held.revision;
        arrive(&service, "u_ann", "b").await;
        assert_eq!(deployment(&service).await.revision, revision);
        let caller = service.caller(&call("u_ann", AT)).await.unwrap();
        assert_eq!(
            caller.identities,
            [identities[0].key.clone()].into_iter().collect()
        );
    });
}

#[test]
fn a_login_that_gave_no_name_gives_an_identity_with_only_its_email() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        sign_up(
            store.as_ref(),
            "u_ben",
            &[("oidc", None, &["ben@a.example"])],
        )
        .await;
        arrive(&service, "u_ben", "a").await;
        let held = deployment(&service).await;
        let identity = held.identities.values().next().unwrap();
        assert_eq!(identity.name, None);
        assert_eq!(identity.display(), "ben@a.example");
    });
}

#[test]
fn a_second_email_of_the_user_matches_the_identity_holding_only_it() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        seed(&service, "who_bea", Some("Bea"), &["bea@z.example"]).await;
        let revision = deployment(&service).await.revision;
        // The email the identity holds sorts last of the user's two, on a second login.
        sign_up(
            store.as_ref(),
            "u_bea",
            &[
                ("oidc", None, &["bea@a.example"]),
                ("tailscale", None, &["bea@z.example"]),
            ],
        )
        .await;
        arrive(&service, "u_bea", "a").await;
        assert_eq!(deployment(&service).await.revision, revision);
        let caller = service.caller(&call("u_bea", AT)).await.unwrap();
        let key: IdentityKey = "who_bea".parse().unwrap();
        assert_eq!(caller.identities, [key].into_iter().collect());
    });
}

#[test]
fn a_user_whose_email_an_identity_holds_creates_nothing_and_is_that_identity() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        seed(
            &service,
            "who_ana",
            Some("Ana Ruiz"),
            &["ana@work.example", "ana@home.example"],
        )
        .await;
        let revision = deployment(&service).await.revision;
        // Only the second of the identity's emails is verified on the login, and in other case.
        sign_up(
            store.as_ref(),
            "u_ana",
            &[("oidc", Some("A. Ruiz"), &["Ana@Home.Example"])],
        )
        .await;
        arrive(&service, "u_ana", "a").await;
        assert_eq!(deployment(&service).await.revision, revision);
        let caller = service.caller(&call("u_ana", AT)).await.unwrap();
        let key: IdentityKey = "who_ana".parse().unwrap();
        assert_eq!(caller.identities, [key].into_iter().collect());
    });
}

#[test]
fn users_arriving_at_once_with_the_same_email_create_one_identity() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        // Two accounts at two providers that verify one email: two users, one person.
        sign_up(
            store.as_ref(),
            "u_one",
            &[("oidc", None, &["twin@a.example"])],
        )
        .await;
        sign_up(
            store.as_ref(),
            "u_two",
            &[("tailscale", None, &["twin@a.example"])],
        )
        .await;
        let (first, second) = (service.clone(), service.clone());
        let one = async move {
            let mut keys = Bodies("one", 0);
            first.arrive(&call("u_one", AT), &mut keys).await
        };
        let two = async move {
            let mut keys = Bodies("two", 0);
            second.arrive(&call("u_two", AT), &mut keys).await
        };
        let (one, two) = tokio::join!(one, two);
        one.unwrap();
        two.unwrap();
        let held = deployment(&service).await;
        assert_eq!(held.identities.values().count(), 1);
        for user in ["u_one", "u_two"] {
            let caller = service.caller(&call(user, AT)).await.unwrap();
            assert_eq!(caller.identities.len(), 1, "{user}");
        }
    });
}

#[test]
fn an_identity_that_lost_the_email_is_made_again_on_the_next_arrival() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        sign_up(
            store.as_ref(),
            "u_ann",
            &[("oidc", None, &["ann@a.example"])],
        )
        .await;
        arrive(&service, "u_ann", "a").await;
        let first = deployment(&service).await;
        let key = first.identities.values().next().unwrap().key.clone();
        // The identity is edited to hold no email: nothing holds one of Ann's now.
        let edit = format!("- op: edit_identity\n  identity: {{key: {key}, name: Someone Else}}\n");
        let edited = patch("p_edit", "deployment", first.revision.get(), &edit);
        applied(service.patch(&call("u_ann", AT), &domain(edited)).await);
        arrive(&service, "u_ann", "b").await;
        let again = deployment(&service).await;
        assert_eq!(again.identities.values().count(), 2);
        let caller = service.caller(&call("u_ann", AT)).await.unwrap();
        assert_eq!(caller.identities.len(), 1);
        assert!(!caller.identities.contains(&key));
    });
}

#[test]
fn a_user_goes_by_their_identity_then_their_email_then_their_login() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        seed(&service, "who_ana", Some("Ana Ruiz"), &["ana@a.example"]).await;
        seed(&service, "who_bare", None, &["bare@a.example"]).await;
        sign_up(
            store.as_ref(),
            "u_ana",
            &[("oidc", Some("A. Login"), &["ana@a.example"])],
        )
        .await;
        sign_up(
            store.as_ref(),
            "u_bare",
            &[("oidc", Some("B. Login"), &["bare@a.example"])],
        )
        .await;
        sign_up(
            store.as_ref(),
            "u_named",
            &[("oidc", Some("Named Login"), &["gone@a.example"])],
        )
        .await;
        sign_up(
            store.as_ref(),
            "u_plain",
            &[("oidc", None, &["plain@a.example"])],
        )
        .await;
        let asked: Vec<UserId> = ["u_ana", "u_nobody", "u_bare", "u_named", "u_plain"]
            .iter()
            .map(|user| user.parse().unwrap())
            .collect();
        let names = service.user_names(&asked).await.unwrap();
        let by: Vec<_> = names
            .iter()
            .map(|each| (each.user.as_str(), each.name.as_str()))
            .collect();
        assert_eq!(
            by,
            [
                ("u_ana", "Ana Ruiz"),
                ("u_bare", "bare@a.example"),
                ("u_named", "Named Login"),
                ("u_plain", "plain@a.example"),
            ]
        );
    });
}

#[test]
fn a_caller_who_has_not_arrived_has_no_identity_and_reading_creates_none() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        sign_up(
            store.as_ref(),
            "u_new",
            &[("oidc", None, &["new@a.example"])],
        )
        .await;
        let caller = service.caller(&call("u_new", AT)).await.unwrap();
        assert!(caller.identities.is_empty());
        assert!(deployment(&service).await.identities.is_empty());
    });
}

async fn apply_as(service: &Service, user: &str, id: &str, target: &str, rev: u32, body: &str) {
    let submitted = patch(id, target, rev, body);
    applied(service.patch(&call(user, AT), &domain(submitted)).await);
}

async fn journey_of(service: &Service, key: &IdentityKey) -> Option<String> {
    deployment(service)
        .await
        .identities
        .get(key)
        .and_then(|identity| identity.journey.as_ref().map(ToString::to_string))
}

/// H3, E8: signing in with an email held by a journey-only identity shares that identity
/// through a deployment patch as the user, so another journey can name them and hard-deleting
/// the original journey keeps them.
#[test]
fn arrival_shares_a_matching_journey_local_identity() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        let seed_one = "- op: create_journey\n  name: Vendor Review\n\
             - op: create_identity\n  identity: {key: who_new, name: New User, emails: [newuser@example.org], journey: j_one}\n";
        let seed_two = "- op: create_journey\n  name: Hiring\n";
        apply_as(&service, "u_seed", "p_j1", "{journey: j_one}", 0, seed_one).await;
        apply_as(&service, "u_seed", "p_j2", "{journey: j_two}", 0, seed_two).await;

        let key: IdentityKey = "who_new".parse().unwrap();
        assert_eq!(journey_of(&service, &key).await.as_deref(), Some("j_one"));

        sign_up(
            store.as_ref(),
            "u_new",
            &[("oidc", Some("New User"), &["newuser@example.org"])],
        )
        .await;
        let mut keys = Bodies("p", 0);
        service
            .arrive(&agent_call("u_new", "ag_script", AT), &mut keys)
            .await
            .unwrap();
        assert_eq!(journey_of(&service, &key).await, None);

        // The promotion event is committed as the user, not the agent.
        let query = EventQuery {
            log: Some(Domain::Deployment),
            types: [EventType::IdentityEdited].into(),
            size: PageSize::MAX,
            ..EventQuery::default()
        };
        let events = store.events(&query).await.unwrap().items;
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event.actor.user.as_str(), "u_new");
        assert_eq!(events[0].event.actor.agent, None);

        // A second arrival hits the fast path and does not move the deployment revision.
        let revision = deployment(&service).await.revision;
        arrive(&service, "u_new", "q").await;
        assert_eq!(deployment(&service).await.revision, revision);

        // Another journey can now name the promoted user, and deleting j_one keeps them.
        let own = "- op: edit_journey\n  name: Hiring\n  owners: [who_new]\n";
        apply_as(&service, "u_new", "p_own", "{journey: j_two}", 1, own).await;
        let dep_rev = deployment(&service).await.revision.get();
        let del = "- op: delete_journey\n  journey: j_one\n  revision: 1\n";
        apply_as(&service, "u_new", "p_del", "deployment", dep_rev, del).await;
        assert!(deployment(&service).await.identities.get(&key).is_some());
        assert_eq!(journey_of(&service, &key).await, None);
    });
}

/// E8: keeping a signed-in user's identity to a journey is refused with `IdentityNotShared`,
/// while keeping a shared non-user with an email is allowed.
#[test]
fn a_signed_in_user_cannot_be_kept_to_a_journey() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        seed(&service, "who_ana", Some("Ana Ruiz"), &["ana@work.example"]).await;
        seed(
            &service,
            "who_chen",
            Some("Chen Wu"),
            &["chen@work.example"],
        )
        .await;
        sign_up(
            store.as_ref(),
            "u_ana",
            &[("oidc", Some("Ana Ruiz"), &["ana@work.example"])],
        )
        .await;
        let create_j = patch(
            "p_j_one",
            "{journey: j_one}",
            0,
            "- op: create_journey\n  name: Vendor Review\n",
        );
        applied(service.patch(&call("u_ana", AT), &domain(create_j)).await);

        let rev = deployment(&service).await.revision.get();
        let demote_ana = patch(
            "p_demote_ana",
            "deployment",
            rev,
            "- op: edit_identity\n  identity: {key: who_ana, name: Ana Ruiz, emails: [ana@work.example], journey: j_one}\n",
        );
        let err = service
            .patch(&call("u_ana", AT), &domain(demote_ana))
            .await
            .unwrap_err();
        let WriteError::Rejected(Rejection::Invalid { violations }) = err else {
            panic!("expected invalid rejection, got {err:?}");
        };
        assert_eq!(violations.as_slice().len(), 1, "{violations:#?}");
        let v = &violations.as_slice()[0];
        assert_eq!(v.code, ViolationCode::IdentityNotShared);
        assert_eq!(
            v.at.subject,
            Some(Subject::Identity("who_ana".parse().unwrap()))
        );
        assert_eq!(v.message, "Ana Ruiz signs in, so they must stay shared");
        assert!(!v.message.contains("who_"), "{}", v.message);

        // Chen has an email but never signed in, so keeping Chen to j_one succeeds.
        let keep_chen = patch(
            "p_keep_chen",
            "deployment",
            rev,
            "- op: edit_identity\n  identity: {key: who_chen, name: Chen Wu, emails: [chen@work.example], journey: j_one}\n",
        );
        applied(service.patch(&call("u_ana", AT), &domain(keep_chen)).await);
        let chen_key: IdentityKey = "who_chen".parse().unwrap();
        assert_eq!(
            deployment(&service)
                .await
                .identities
                .get(&chen_key)
                .unwrap()
                .journey,
            Some("j_one".parse().unwrap())
        );
    });
}

/// E8, H3: creating an identity with an email held by another journey's local person through
/// the service names that person and their journey's title, never printing internal ids.
#[test]
fn cross_journey_email_collision_names_the_person_and_journey_title() {
    on_both(|store| async move {
        let (service, _) = service_over(Arc::clone(&store));
        let create_one = patch(
            "p_j_one",
            "{journey: j_vendor}",
            0,
            "- op: create_journey\n  name: Vendor Evaluation\n\
             - op: create_identity\n  identity: {key: who_zzz, name: Sam Lee, emails: [sam@vendor.example], journey: j_vendor}\n",
        );
        applied(
            service
                .patch(&call("u_seed", AT), &domain(create_one))
                .await,
        );
        let create_two = patch(
            "p_j_two",
            "{journey: j_hiring}",
            0,
            "- op: create_journey\n  name: Hiring Loop\n",
        );
        applied(
            service
                .patch(&call("u_seed", AT), &domain(create_two))
                .await,
        );

        // Use a key that sorts before `who_zzz` to verify we still identify Sam Lee as existing.
        let collide = patch(
            "p_collide",
            "{journey: j_hiring}",
            1,
            "- op: create_identity\n  identity: {key: who_aaa, name: Sam Duplicate, emails: [sam@vendor.example], journey: j_hiring}\n",
        );
        let err = service
            .patch(&call("u_seed", AT), &domain(collide))
            .await
            .unwrap_err();
        let WriteError::Rejected(Rejection::Invalid { violations }) = err else {
            panic!("expected invalid rejection, got {err:?}");
        };
        assert_eq!(violations.as_slice().len(), 1, "{violations:#?}");
        let v = &violations.as_slice()[0];
        assert_eq!(v.code, ViolationCode::EmailTaken);
        assert_eq!(
            v.at.subject,
            Some(Subject::Identity("who_aaa".parse().unwrap()))
        );
        assert!(v.message.contains("sam@vendor.example"), "{}", v.message);
        assert!(v.message.contains("Sam Lee"), "{}", v.message);
        assert!(v.message.contains("Vendor Evaluation"), "{}", v.message);
        assert!(!v.message.contains("who_"), "{}", v.message);
        assert!(!v.message.contains("j_vendor"), "{}", v.message);
    });
}
