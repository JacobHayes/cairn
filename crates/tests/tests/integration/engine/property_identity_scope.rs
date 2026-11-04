//! Property test for identity scope (PRACTICES, Testing; E8, A17): over generated sequences of
//! creating, sharing, keeping, merging and naming people and deleting journeys, every
//! accepted patch leaves every journey naming only shared people and people kept to it, and
//! no kept person outlives their journey.

#[cfg(test)]
mod property {
    use std::fmt::Write as _;

    use crate::engine::support;

    use cairn_engine::Records;
    use cairn_schema::{Deployment, IdentityKey};
    use patina_dst_proptest::prelude::*;

    const JOURNEYS: [&str; 2] = ["j_a", "j_b"];

    fn person(index: u8) -> String {
        format!("who_p{}", index % 3)
    }

    /// Two journeys, each with an identity decision `n_who`, and three shared people.
    fn start() -> Records {
        let mut records = Records::default();
        for journey in JOURNEYS {
            records = support::accepted_to(
                &records,
                &format!("{{journey: {journey}}}"),
                "- op: create_journey\n  name: Journey\n- op: add_node\n  node: {key: n_who, id: who, kind: decision, title: Who, prompt: Who?, answer_type: identity}\n",
            );
        }
        let mut people = String::new();
        for index in 0..3 {
            let key = person(index);
            writeln!(
                people,
                "- op: create_identity\n  identity: {{key: {key}, name: Person}}"
            )
            .unwrap();
        }
        support::accepted_to(&records, "deployment", &people)
    }

    /// The identity a key names, through an alias.
    fn resolved<'a>(
        deployment: &'a Deployment,
        key: &IdentityKey,
    ) -> Option<&'a cairn_schema::Identity> {
        deployment.identities.get(key).or_else(|| {
            deployment
                .aliases
                .get(key)
                .and_then(|target| deployment.identities.get(target))
        })
    }

    /// A merge names every journey referring to either person, or an alias of one, at its revision.
    fn merge(records: &Records, survivor: &str, merged: &str) -> (String, String) {
        let keys: Vec<IdentityKey> = [survivor, merged]
            .into_iter()
            .map(|key| key.parse().unwrap())
            .chain(
                records
                    .deployment
                    .aliases
                    .iter()
                    .filter(|(_, target)| [survivor, merged].contains(&target.as_str()))
                    .map(|(alias, _)| alias.clone()),
            )
            .collect();
        let named: Vec<String> = records
            .journeys
            .iter()
            .filter(|(_, journey)| {
                journey
                    .identity_references()
                    .iter()
                    .any(|key| keys.contains(key))
            })
            .map(|(id, journey)| format!("{id}: {}", journey.revision.get()))
            .collect();
        (
            "deployment".to_owned(),
            format!(
                "- op: merge_identities\n  survivor: {survivor}\n  merged: [{merged}]\n  journeys: {{{}}}\n",
                named.join(", ")
            ),
        )
    }

    /// The patch an operation stands for: its target and mutations.
    fn patch_of(
        records: &Records,
        (kind, one, other, journey): (u8, u8, u8, u8),
    ) -> (String, String) {
        let journey = JOURNEYS[usize::from(journey) % 2];
        let who = person(one);
        match kind % 6 {
            0 => (
                format!("{{journey: {journey}}}"),
                format!("- op: answer\n  decision: n_who\n  value: {{identity: {who}}}\n"),
            ),
            1 => (
                "deployment".to_owned(),
                format!("- op: edit_identity\n  identity: {{key: {who}, name: Person}}\n"),
            ),
            2 => (
                "deployment".to_owned(),
                format!(
                    "- op: edit_identity\n  identity: {{key: {who}, name: Person, journey: {journey}}}\n"
                ),
            ),
            3 => merge(records, &who, &person(other)),
            4 => {
                let revision = records
                    .journeys
                    .get(&journey.parse().unwrap())
                    .map_or(0, |held| held.revision.get());
                (
                    "deployment".to_owned(),
                    format!("- op: delete_journey\n  journey: {journey}\n  revision: {revision}\n"),
                )
            }
            _ => {
                let kept = if other % 3 == 0 {
                    String::new()
                } else {
                    format!(", journey: {}", JOURNEYS[usize::from(other) % 2])
                };
                (
                    "deployment".to_owned(),
                    format!(
                        "- op: create_identity\n  identity: {{key: who_n{one}{other}, name: New{kept}}}\n"
                    ),
                )
            }
        }
    }

    proptest! {
        /// E8: after every accepted patch, each journey's references resolve to a shared person
        /// or one kept to that journey, and every person is kept to a journey that exists.
        #[test]
        fn every_accepted_patch_keeps_each_person_to_their_journey(
            operations in prop::collection::vec((0u8..6, 0u8..3, 0u8..3, 0u8..2), 1..40),
        ) {
            let mut records = start();
            for operation in operations {
                let (target, mutations) = patch_of(&records, operation);
                let patch = support::patch_to(&records, &target, &mutations);
                let Ok(applied) = support::apply(&records, &patch, &support::fixed_inputs()) else {
                    continue;
                };
                records = applied.records().clone();
                for (id, journey) in &records.journeys {
                    for (_, key) in journey.identity_mentions() {
                        let named = resolved(&records.deployment, key);
                        prop_assert!(named.is_some(), "{id} names {key}, who does not exist");
                        let kept = named.and_then(|found| found.journey.as_ref());
                        prop_assert!(
                            kept.is_none_or(|kept| kept == id),
                            "{id} names {key}, who is kept to {kept:?}"
                        );
                    }
                }
                for identity in records.deployment.identities.values() {
                    if let Some(kept) = &identity.journey {
                        prop_assert!(
                            records.journeys.contains_key(kept),
                            "{} is kept to {kept}, which does not exist",
                            identity.key
                        );
                    }
                }
            }
        }
    }
}
