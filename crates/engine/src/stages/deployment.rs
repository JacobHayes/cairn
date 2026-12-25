//! The deployment holds (E6, H3): every alias names an identity and is not one itself, so an
//! alias resolves in one step with no cycle, each identity has a name, an email, or both, and
//! each email belongs to one identity; a merge
//! joins two identities' emails and aliases, so each identity is held to its email and alias
//! limits here too. Checked when the patch wrote deployment records. Cost: one pass over
//! identities and aliases.

use std::collections::BTreeMap;

use cairn_schema::{
    Email, EventType, Identity, IdentityKey, Limit, PatchTarget, Subject, Violation, ViolationCode,
};

use super::Check;
use crate::validate::violation;

/// Runs the deployment checks.
pub(super) fn check(check: &mut Check<'_, '_>) {
    let session = check.session;
    let wrote = matches!(session.patch.target, PatchTarget::Deployment)
        || !session.created_identities.is_empty();
    if !wrote {
        return;
    }
    let deployment = &session.candidate.deployment;
    for (alias, target) in &deployment.aliases {
        if deployment.identities.get(alias).is_some() || deployment.identities.get(target).is_none()
        {
            let mut found = violation(
                ViolationCode::AliasCycle,
                "an alias resolves to one existing identity and is not an identity itself",
            );
            found.at.subject = Some(Subject::Identity(alias.clone()));
            found.related.push(Subject::Identity(target.clone()));
            check.violations.push(found);
        }
    }
    // PRACTICES, Explicit limits: the deployment record, like a graph, is at most 16 MiB.
    let bytes = match cairn_schema::to_json(deployment) {
        Ok(json) => json.len(),
        Err(error) => panic!("a deployment always serializes: {error}"),
    };
    if Limit::GraphBytes.check(bytes).is_err() {
        let mut found = violation(
            ViolationCode::LimitExceeded,
            format!("the deployment serializes to {bytes} bytes, past graph_bytes_max"),
        );
        found.at.subject = Some(Subject::Deployment);
        found.limit = Some(Limit::GraphBytes);
        check.violations.push(found);
    }
    identity_limits(check);
    let mut holders: BTreeMap<&Email, &Identity> = BTreeMap::new();
    for identity in deployment.identities.values() {
        if identity.name.is_none() && identity.emails.is_empty() {
            let mut found = violation(
                ViolationCode::IdentityEmpty,
                "an identity has a name, an email, or both",
            );
            found.at.subject = Some(Subject::Identity(identity.key.clone()));
            check.violations.push(found);
        }
        for email in &identity.emails {
            if let Some(first) = holders.insert(email, identity) {
                check
                    .violations
                    .push(email_taken(check, email, first, identity));
            }
        }
    }
}

fn identity_written_by_patch(check: &Check<'_, '_>, key: &IdentityKey) -> bool {
    check.session.created_identities.contains(key)
        || check.events.iter().any(|event| {
            matches!(
                event.event_type,
                EventType::IdentityCreated | EventType::IdentityEdited
            ) && event.subject == Subject::Identity(key.clone())
        })
}

// PRD: E8, H3.
/// Reports a duplicate email across two identities. When the email already belongs to a
/// person kept to a different journey, names that person and their journey (by title when
/// loaded, never by id) so the caller can share them instead of creating a second record.
fn email_taken(
    check: &Check<'_, '_>,
    email: &Email,
    first: &Identity,
    second: &Identity,
) -> Violation {
    let session = check.session;
    let first_written = identity_written_by_patch(check, &first.key);
    let second_written = identity_written_by_patch(check, &second.key);
    let (existing, written) = if first_written && !second_written {
        (second, first)
    } else if second_written && !first_written {
        (first, second)
    } else if second.journey.is_some() && first.journey != second.journey {
        (second, first)
    } else {
        (first, second)
    };
    let cross_journey = existing
        .journey
        .as_ref()
        .filter(|_| existing.journey != written.journey);
    let message = match cross_journey {
        Some(journey_id) => {
            let title = session
                .candidate
                .journeys
                .get(journey_id)
                .map(|journey| journey.header.name.as_str());
            match title {
                Some(title) => format!(
                    "{} already belongs to {}, who is only in \"{title}\"; share them there instead of creating a second record",
                    email.as_str(),
                    existing.display(),
                ),
                None => format!(
                    "{} already belongs to {}, who is only in another journey; share them instead of creating a second record",
                    email.as_str(),
                    existing.display(),
                ),
            }
        }
        None => format!("{} is held by two identities", email.as_str()),
    };
    let mut found = violation(ViolationCode::EmailTaken, message);
    found.at.subject = Some(Subject::Identity(written.key.clone()));
    found.related.push(Subject::Identity(existing.key.clone()));
    if let Some(journey_id) = cross_journey {
        found.related.push(Subject::Journey(journey_id.clone()));
    }
    found
}

/// PRACTICES, Explicit limits: each identity holds at most `email_count_per_identity_max` emails
/// and is the target of at most `alias_count_per_identity_max` aliases.
fn identity_limits(check: &mut Check<'_, '_>) {
    let deployment = &check.session.candidate.deployment;
    let emails = deployment.identities.values().filter_map(|identity| {
        Limit::EmailCountPerIdentity
            .check(identity.emails.len())
            .err()
            .map(|exceeded| (&identity.key, exceeded))
    });
    let aliases = deployment.alias_counts_exceeded();
    for (key, exceeded) in emails.chain(aliases) {
        let mut found = violation(
            ViolationCode::LimitExceeded,
            format!(
                "the identity has {}, past {}",
                exceeded.count,
                exceeded.limit.name()
            ),
        );
        found.at.subject = Some(Subject::Identity(key.clone()));
        found.limit = Some(exceeded.limit);
        check.violations.push(found);
    }
}
