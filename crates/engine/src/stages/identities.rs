//! Identity references resolve (PRD Invariants: journey, identity answers resolve to identities;
//! E6, E8): every identity a graph the patch wrote names, and every owner of a journey it wrote,
//! is an identity of the candidate deployment or an alias of one, and a shared one or, in a
//! journey, one kept to it. An identity written as kept to a journey names a journey of the
//! candidate. An identity merge is checked against every journey referencing either identity:
//! each must still hold every invariant with the merge applied. Cost: one pass over each
//! written graph's mentions and the identity values its conditions compare, each one map
//! lookup, so at the node limit a few lookups per node.

use cairn_schema::{
    Deployment, GraphId, IdentityKey, JourneyId, Mention, NodeKey, Subject, Violation,
    ViolationCode,
};

use super::Check;
use crate::graph::Tree;
use crate::identity;
use crate::validate::{GraphCheck, at_node, violation};

/// A violation of `code` at where `mention` names an identity: its node, role, or the
/// journey it owns.
fn place(
    mention: &Mention,
    owned: Option<&JourneyId>,
    tree: &Tree,
    code: ViolationCode,
    message: String,
) -> Violation {
    match mention {
        Mention::Answer(node) | Mention::Participation(node) => at_node(tree, node, code, message),
        Mention::RoleFill(role) => {
            let mut found = violation(code, message);
            found.at.subject = Some(Subject::Role(role.clone()));
            found
        }
        Mention::JourneyOwner => {
            let mut found = violation(code, message);
            found.at.subject = owned.map(|id| Subject::Journey(id.clone()));
            found
        }
    }
}

/// Every identity in `mentions` (those of a graph, and of its journey when it is one) that
/// resolves to no identity. A journey's owners are reported at the journey `owned`.
fn unresolved(
    mentions: &[(Mention, &IdentityKey)],
    owned: Option<&JourneyId>,
    tree: &Tree,
    deployment: &Deployment,
) -> Vec<Violation> {
    let mut found = Vec::new();
    for (mention, key) in mentions {
        if identity::resolve(deployment, key).is_some() {
            continue;
        }
        let message = format!("{key} is not an identity of this deployment");
        let mut missing = place(
            mention,
            owned,
            tree,
            ViolationCode::IdentityUnresolved,
            message,
        );
        missing.related.push(Subject::Identity((*key).clone()));
        found.push(missing);
    }
    found
}

// PRD: E8.
/// Every identity a graph names, in `mentions` or in a condition, that resolves to one kept to
/// a journey other than `scope`, the journey the graph is (none for a route's graph, which
/// names only shared people). Reported where the unresolved check reports.
fn out_of_scope(
    mentions: &[(Mention, &IdentityKey)],
    scope: Option<&JourneyId>,
    tree: &Tree,
    deployment: &Deployment,
    compared: &[(NodeKey, IdentityKey)],
) -> Vec<Violation> {
    let kept_elsewhere = |key: &IdentityKey| -> Option<(IdentityKey, String)> {
        let found = deployment
            .identities
            .get(identity::resolve(deployment, key)?)?;
        (found.journey.is_some() && found.journey.as_ref() != scope)
            .then(|| (found.key.clone(), found.display().to_owned()))
    };
    let message = |name: &str| match scope {
        Some(_) => {
            format!("{name} is kept to another journey; share them first or name someone else")
        }
        None => format!(
            "{name} is kept to one journey, and a route names only shared people; name a role instead"
        ),
    };
    let mut found = Vec::new();
    for (mention, key) in mentions {
        if let Some((identity, name)) = kept_elsewhere(key) {
            let mut scoped = place(
                mention,
                scope,
                tree,
                ViolationCode::IdentityNotShared,
                message(&name),
            );
            scoped.related.push(Subject::Identity(identity));
            found.push(scoped);
        }
    }
    for (node, key) in compared {
        if let Some((identity, name)) = kept_elsewhere(key) {
            let mut scoped = at_node(tree, node, ViolationCode::IdentityNotShared, message(&name));
            scoped.related.push(Subject::Identity(identity));
            found.push(scoped);
        }
    }
    found
}

// PRD: E8.
/// Every identity the patch wrote with a journey names a journey of the candidate: one the
/// patch creates counts wherever it comes in the patch.
fn journeys_exist(check: &mut Check<'_, '_>) {
    let candidate = &check.session.candidate;
    for key in &check.session.kept_identities {
        let Some(identity) = candidate.deployment.identities.get(key) else {
            continue;
        };
        let Some(journey) = &identity.journey else {
            continue;
        };
        if candidate.journeys.contains_key(journey) {
            continue;
        }
        let mut found = violation(
            ViolationCode::TargetMissing,
            format!(
                "{} is kept to a journey that does not exist",
                identity.display()
            ),
        );
        found.at.subject = Some(Subject::Identity(key.clone()));
        found.related.push(Subject::Journey(journey.clone()));
        check.violations.push(found);
    }
}

/// Runs the identity checks.
pub(super) fn check(check: &mut Check<'_, '_>) {
    let session = check.session;
    let candidate = &session.candidate;
    for id in super::graphs::written(check) {
        let Some(document) = candidate.graph(&id) else {
            continue;
        };
        let tree = Tree::build(document);
        let (mentions, owned) = match &id {
            GraphId::Journey(journey) => (
                candidate
                    .journeys
                    .get(journey)
                    .map_or_else(Vec::new, |journey| journey.identity_mentions()),
                Some(journey),
            ),
            GraphId::RouteDraft(_) | GraphId::RouteVersion { .. } => {
                (document.identity_mentions(), None)
            }
        };
        let deployment = &candidate.deployment;
        check
            .violations
            .extend(unresolved(&mentions, owned, &tree, deployment));
        check.violations.extend(out_of_scope(
            &mentions,
            owned,
            &tree,
            deployment,
            &document.condition_identity_mentions(),
        ));
    }
    journeys_exist(check);
    check
        .violations
        .extend(crate::mutate::scope_refusals(session));
    check
        .violations
        .extend(crate::mutate::removal_refusals(session));
    for id in &session.merge_checked {
        let Some(journey) = candidate.journeys.get(id) else {
            continue;
        };
        let document = &journey.graph;
        let tree = Tree::build(document);
        let graph = GraphCheck {
            document,
            tree: &tree,
            journey: true,
        };
        let mut broken = unresolved(
            &journey.identity_mentions(),
            Some(id),
            &tree,
            &candidate.deployment,
        );
        crate::validate::with_plan(&graph, &candidate.deployment, &mut broken);
        for inner in broken {
            let mut found = violation(
                ViolationCode::MergeBreaksJourney,
                format!("journey {id} would break: {}", inner.message),
            );
            found.at.mutation = None;
            found.related = vec![Subject::Journey(id.clone())];
            found.related.extend(inner.at.subject);
            // F5: a merge that makes date constraints apply carries their chains.
            found.chains = inner.chains;
            check.violations.push(found);
        }
    }
}
