//! Dry-run a route graph under hypothetical decision answers (C14): starts an in-memory
//! journey from the route on a chosen day, records the answers, validates the result, and
//! derives it, never storing anything.
//!
//! Cost: one [`apply`](crate::apply) and one [`derive`](crate::derive) at `node_count_max`
//! (2,000 nodes), over a single in-memory copy of the route graph and deployment.

use std::collections::{BTreeMap, BTreeSet};

use cairn_schema::{
    AnswerValue, Deployment, DeriveInputs, IdentitySet, JourneyId, Limit, Lineage, Location,
    Mutation, Mutations, NodeKey, Patch, PatchId, PatchTarget, Rejection, Revision, Route,
    RouteHeader, RouteId, RouteVersion, Timestamp, Title, VersionNumber, Violation, ViolationCode,
    Violations,
};

use crate::derive::{Derived, derive};
use crate::graph::{Document, Graph};
use crate::pipeline::{ApplyInputs, apply};
use crate::records::Records;

/// C14: builds the scratch records and initial `CreateJourney` patch for trialing `graph`, so
/// callers can load transitive included routes and versions via [`crate::reads`] before calling
/// [`trial`].
#[must_use]
pub fn setup(
    route: Option<&RouteId>,
    graph: &Document,
    deployment: Deployment,
    published_at: Timestamp,
) -> (Records, Lineage, Patch) {
    let journey_id = scratch_journey_id();
    let route_id = match route {
        Some(id) => id.clone(),
        None => scratch_route_id(),
    };
    let version = VersionNumber::FIRST;
    let route_record = Route {
        header: RouteHeader {
            id: route_id.clone(),
            name: scratch_title(),
            description: None,
            retired: false,
        },
        revision: Revision::NONE.next(),
        versions: BTreeSet::from([version]),
    };
    let route_version = RouteVersion {
        route: route_id.clone(),
        version,
        published_at,
        graph: graph.clone(),
    };
    let lineage = Lineage {
        route: route_id.clone(),
        version,
    };
    let records = Records {
        deployment,
        routes: BTreeMap::from([(route_id, route_record)]),
        versions: BTreeMap::from([(lineage.clone(), route_version)]),
        ..Records::default()
    };
    let patch = match trial_patch(&journey_id, lineage.clone(), &BTreeMap::new()) {
        Ok(patch) => patch,
        Err(error) => unreachable!("a create_journey patch with no answers fits: {error:?}"),
    };
    (records, lineage, patch)
}

/// C14: derives a journey started from `graph` on `inputs.today` with `answers` recorded,
/// never stored. Runs the real `create_journey` + `answer` patch through `apply` and `derive`
/// against scratch in-memory records so every rule matches a real journey. Any included routes
/// and their latest published versions already loaded in `records` are expanded (A21).
///
/// # Errors
///
/// [`Rejection::Invalid`] with every violation when any answer breaks a rule (wrong answer
/// type, unknown decision key, decision out of scope, unknown identity, or too many answers
/// for one patch), or when an included route cannot expand.
///
/// # Panics
///
/// Never on a valid route graph: panics only if an internal scratch identifier fails to parse
/// or a journey that `apply` just accepted is missing or fails validation.
pub fn trial(
    records: &Records,
    lineage: Lineage,
    answers: &BTreeMap<NodeKey, AnswerValue>,
    inputs: &ApplyInputs,
    derive_inputs: &DeriveInputs,
) -> Result<(Graph, Derived), Rejection> {
    let journey_id = scratch_journey_id();
    let patch = trial_patch(&journey_id, lineage, answers)?;
    let applied = apply(records, &patch, inputs)?;
    let journey = applied
        .records()
        .journeys
        .get(&journey_id)
        .unwrap_or_else(|| unreachable!("an accepted create_journey patch holds the journey"));
    let built = match Graph::new(journey.graph.clone(), &records.deployment) {
        Ok(built) => built,
        Err(violations) => {
            unreachable!("an accepted journey graph passes validation: {violations:?}")
        }
    };
    let derived = derive(&built, Some(journey.header.created_on), derive_inputs);
    Ok((built, derived))
}

fn scratch_journey_id() -> JourneyId {
    match "j_trial".parse() {
        Ok(id) => id,
        Err(error) => unreachable!("a fixed scratch journey id parses: {error}"),
    }
}

fn scratch_route_id() -> RouteId {
    match "trial".parse() {
        Ok(id) => id,
        Err(error) => unreachable!("a fixed scratch route id parses: {error}"),
    }
}

fn scratch_title() -> Title {
    match "Trial".parse() {
        Ok(title) => title,
        Err(error) => unreachable!("a fixed scratch title parses: {error}"),
    }
}

fn trial_patch(
    journey_id: &JourneyId,
    lineage: Lineage,
    answers: &BTreeMap<NodeKey, AnswerValue>,
) -> Result<Patch, Rejection> {
    let patch_id: PatchId = match "p_trial".parse() {
        Ok(id) => id,
        Err(error) => unreachable!("a fixed scratch patch id parses: {error}"),
    };
    let mut raw = Vec::with_capacity(answers.len().saturating_add(1));
    raw.push(Mutation::CreateJourney {
        name: scratch_title(),
        description: None,
        owners: IdentitySet::default(),
        from: Some(lineage),
    });
    for (decision, value) in answers {
        raw.push(Mutation::Answer {
            decision: decision.clone(),
            value: value.clone(),
            rationale: None,
        });
    }
    let mutations = Mutations::new(raw).map_err(|_| {
        let violation = Violation {
            code: ViolationCode::LimitExceeded,
            at: Location::default(),
            message: "more trial answers than one patch may hold".to_owned(),
            related: Vec::new(),
            limit: Some(Limit::MutationCountPerPatch),
            failures: BTreeSet::new(),
            chains: None,
            caused_by: BTreeSet::new(),
        };
        let violations = match Violations::new(vec![violation]) {
            Ok(list) => list,
            Err(error) => unreachable!("one violation is a non-empty list: {error}"),
        };
        Rejection::Invalid { violations }
    })?;
    Ok(Patch {
        id: patch_id,
        target: PatchTarget::Journey(journey_id.clone()),
        base_revision: Revision::NONE,
        deployment_revision: None,
        mutations,
    })
}
