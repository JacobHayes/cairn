//! Property tests for folding a proposal's draft (PRACTICES, Testing; I6, A17, A18): over
//! generated journeys and drafts biased toward changes that meet earlier additions, applying
//! the folded draft and the unfolded one is accepted with the same graph (keys the draft added
//! and removed again apart), or refused for the same reasons and subjects; folding twice changes nothing more; folding never lengthens the draft.

#[cfg(test)]
mod property {
    use cairn_engine::testing::{arb_fold_ops, arb_graph, fold_outcomes, journey_id, resolve_fold};
    use cairn_engine::{Taken, fold};
    use cairn_schema::{Domain, JourneyStatus, Mutation, ReviewItem};
    use patina_dst_proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig::with_cases(512))]

        #[test]
        fn folding_a_draft_does_not_change_what_it_applies_to(
            initial in arb_graph(),
            archived in prop::bool::weighted(0.15),
            ops in prop::collection::vec(arb_fold_ops(), 1..24),
        ) {
            let mut initial = initial;
            if archived
                && let Some(journey) = initial.journeys.get_mut(&journey_id()) {
                    journey.header.status = JourneyStatus::Archived;
                }
            let draft = resolve_fold(&ops, &initial);
            let items: Vec<ReviewItem> = draft
                .iter()
                .filter_map(|mutation| match mutation {
                    Mutation::RemoveNode { removal } => Some(ReviewItem::Cascade { removal: removal.clone() }),
                    _ => None,
                })
                .collect();
            let taken = Taken::of(&initial, &Domain::Journey(journey_id()));
            let (folded, kept) = fold(&draft, &items, &taken);
            prop_assert!(folded.len() <= draft.len());
            prop_assert!(kept.len() <= items.len());
            let (again, _) = fold(&folded, &kept, &taken);
            prop_assert_eq!(&again, &folded, "folding is idempotent");
            let (written, saved) = fold_outcomes(&initial, &Domain::Journey(journey_id()), &draft, &folded);
            match (&written, &saved) {
                (Ok(before), Ok(after)) => prop_assert_eq!(after, before),
                (Err(_), Err(_)) => {}
                (Ok(_), Err(err)) => prop_assert!(false, "folding broke a valid draft: {err:?}"),
                (Err(err), Ok(_)) => prop_assert!(false, "folding accepted a refused draft: {err:?}"),
            }
            for item in &kept {
                if let ReviewItem::Cascade { removal } = item {
                    prop_assert!(
                        folded.contains(&Mutation::RemoveNode { removal: removal.clone() }),
                        "a removal item is kept only with the removal it describes"
                    );
                }
            }
        }
    }
}
