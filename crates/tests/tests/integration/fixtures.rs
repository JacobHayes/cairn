//! The fixtures (fixtures/) as the integration tests use them: where they live, a journey
//! scenario, the patch that publishes a fixture's route, and playing a fixture into a service.
#![cfg(test)]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use cairn_schema::{Patch, RouteFile, Scenario, Timestamp, from_yaml};
use cairn_service::{DeploymentSettings, Service};
use cairn_store::{AuthStore, LoginRecord, UserRecord};
use jiff::tz::TimeZone;

/// The repository's fixtures directory.
pub fn fixtures_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures")
}

/// A fixture's journey scenario.
pub fn scenario(name: &str) -> Scenario {
    let path = fixtures_root().join(name).join("journey.yaml");
    from_yaml(&std::fs::read_to_string(&path).unwrap()).unwrap()
}

/// The settings of a deployment that loads the fixtures: the time zone they declare
/// (`fixtures/deployment.yaml`).
pub fn settings() -> DeploymentSettings {
    let text = std::fs::read_to_string(fixtures_root().join("deployment.yaml")).unwrap();
    let name = cairn_service::time_zone(&text).unwrap();
    let zone = TimeZone::get(name.as_str()).unwrap();
    let admins = ["ana@example.org".parse().unwrap()].into_iter().collect();
    DeploymentSettings::new(name, zone).with_admin_emails(admins)
}

/// A fixture's route file.
fn route_text(name: &str) -> String {
    std::fs::read_to_string(fixtures_root().join(name).join("route.yaml")).unwrap()
}

/// The patch that creates a fixture's route and publishes its file as version 1, as every
/// scenario expects (fixtures/README.md).
pub fn publish_fixture_route(name: &str) -> Patch {
    cairn_service::route_patch(name, &route_text(name)).unwrap()
}

/// Plays fixture `name` into `service`: the shared people, its route (and any fixture routes it
/// transitively includes, included routes first) when it has one, and its scenario's first `first`
/// steps or all of them, each as its actor at its time. Answers the time of the last step played,
/// the clock a test continues from.
pub async fn play_fixture(
    service: &Service,
    name: &str,
    first: Option<usize>,
) -> Option<Timestamp> {
    let people = crate::people::people_step();
    cairn_service::play(service, &[people], None).await.unwrap();
    publish_route_with_includes(service, name, &mut BTreeSet::new()).await;
    let scenario = scenario(name);
    let steps = scenario.steps.as_slice();
    cairn_service::play(service, steps, first).await.unwrap();
    steps
        .iter()
        .take(first.unwrap_or(steps.len()))
        .next_back()
        .map(|step| step.at)
}

fn publish_route_with_includes<'a>(
    service: &'a Service,
    name: &'a str,
    published: &'a mut BTreeSet<String>,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send + 'a>> {
    Box::pin(async move {
        if !published.insert(name.to_owned()) {
            return;
        }
        if !fixtures_root().join(name).join("route.yaml").exists() {
            return;
        }
        let text = route_text(name);
        let file: RouteFile = from_yaml(&text).unwrap();
        let deps: Vec<String> = file
            .nodes
            .as_slice()
            .iter()
            .filter_map(|node| node.payload.includes().map(|id| id.as_str().to_owned()))
            .collect();
        for dep in deps {
            publish_route_with_includes(service, &dep, published).await;
        }
        cairn_service::publish_route(service, name, &text)
            .await
            .unwrap();
    })
}

/// Signs `user` in at the fixture provider with `email` verified, as the demo's fixture logins
/// do for Ana and Ben: a login only, no identity is created.
pub async fn sign_in(store: &impl AuthStore, user: &str, email: &str) {
    let at: Timestamp = "2026-09-01T12:00:00Z".parse().unwrap();
    store
        .put_user(UserRecord {
            id: user.parse().unwrap(),
            created_at: at,
        })
        .await
        .unwrap();
    store
        .put_login(LoginRecord {
            provider: "fixture".parse().unwrap(),
            subject: user.parse().unwrap(),
            user: user.parse().unwrap(),
            name: None,
            verified_emails: [email.parse().unwrap()].into_iter().collect(),
            linked_at: at,
        })
        .await
        .unwrap();
}
