//! Folding a proposal's draft at the limits (PRACTICES, Explicit limits; the validation
//! ladder: cost tests budgeted in operations, not wall-clock time; I6). A draft adds
//! `node_count_max` leaves and removes every one again: every removal cancels its addition,
//! which must cost the node's own work and not a pass over the draft. The operations are
//! the fold's own reads of what mutations name; reading a node in place copies nothing, which
//! the schema's walk guarantees by construction.

#[cfg(test)]
mod cost {
    use std::collections::BTreeSet;

    use cairn_engine::testing::fold_operation_count;
    use cairn_schema::limits::NODE_COUNT_MAX;
    use cairn_schema::{Mutation, Removal};

    use crate::engine::support;

    /// Operations the fold may spend per mutation of the draft, per pass: each mutation taken,
    /// the keys it names read a few times, and each drafted node a removal or barrier visits.
    const OPERATIONS_PER_MUTATION_MAX: u64 = 8;

    /// The passes a draft that cancels completely may take: one that drops everything, and
    /// one that finds nothing more to drop.
    const PASSES_MAX: u64 = 2;

    fn assert_within(operations: u64, mutations: usize, passes: u64) {
        assert_within_naming(operations, mutations, 0, passes);
    }

    /// As [`assert_within`], for a draft whose nodes name `names` keys beyond one or two
    /// each: every read of them is a few operations per key, per pass.
    fn assert_within_naming(operations: u64, mutations: usize, names: usize, passes: u64) {
        assert!(passes <= PASSES_MAX, "{passes} passes");
        let budget = (OPERATIONS_PER_MUTATION_MAX * mutations as u64
            + OPERATIONS_PER_MUTATION_MAX * names as u64)
            * passes;
        assert!(
            operations <= budget,
            "{operations} operations for {mutations} mutations in {passes} passes, over {budget}"
        );
    }

    #[test]
    fn cancelling_every_addition_of_a_full_draft_costs_the_additions() {
        let keys: Vec<String> = (0..NODE_COUNT_MAX).map(|at| format!("n_c{at}")).collect();
        let mut draft: Vec<Mutation> = keys
            .iter()
            .map(|key| {
                let node = support::node(&format!(
                    "key: {key}\nid: {}\nkind: action\ntitle: Leaf\n",
                    key.replace("n_", "")
                ));
                Mutation::AddNode { node }
            })
            .collect();
        draft.extend(keys.iter().map(|key| Mutation::RemoveNode {
            removal: Removal {
                node: key.parse().unwrap(),
                descendants: BTreeSet::default(),
                edges: BTreeSet::default(),
                resources: BTreeSet::default(),
                annotations: BTreeSet::default(),
                participations: BTreeSet::default(),
            },
        }));
        let (left, operations, passes) = fold_operation_count(&draft);
        assert_eq!(left, 0, "{left} mutations left");
        assert_within(operations, draft.len(), passes);
    }

    /// One node that names many others, then as many edits as a draft may hold: each folds
    /// into the node, which must not be copied or read again for each.
    #[test]
    fn many_edits_to_one_hub_cost_the_edits() {
        let node = hub();
        let mut draft = vec![Mutation::AddNode { node }];
        draft.extend(
            (1..cairn_schema::limits::MUTATION_COUNT_PER_PATCH_MAX).map(|at| {
                serde_json::from_value(serde_json::json!({
                    "op": "set_node_field", "node": "n_big", "value": {"title": format!("Title {at}")}
                }))
                .unwrap()
            }),
        );
        let (left, operations, passes) = fold_operation_count(&draft);
        assert_eq!(left, 1);
        assert_within(operations, draft.len(), passes);
    }

    /// A node that names many others, edited between removals of other leaves, by a field that holds no
    /// reference and one that does: the removals read what names a node, not that node
    /// again for each edit that cannot change it.
    #[test]
    fn editing_a_hub_between_removals_does_not_read_it_again() {
        let node = hub();
        let leaves: usize = 500;
        let mut draft = vec![Mutation::AddNode { node }];
        draft.extend((0..leaves).map(|at| Mutation::AddNode {
            node: support::node(&format!(
                "key: n_s{at}\nid: s{at}\nkind: action\ntitle: Leaf\n"
            )),
        }));
        for at in 0..leaves {
            draft.push(
                serde_json::from_value(serde_json::json!({
                    "op": "set_node_field", "node": "n_big", "value": {"weight": at % 7}
                }))
                .unwrap(),
            );
            draft.push(Mutation::RemoveNode {
                removal: Removal {
                    node: format!("n_s{at}").parse().unwrap(),
                    descendants: BTreeSet::default(),
                    edges: BTreeSet::default(),
                    resources: BTreeSet::default(),
                    annotations: BTreeSet::default(),
                    participations: BTreeSet::default(),
                },
            });
        }
        let (left, operations, passes) = fold_operation_count(&draft);
        assert_eq!(left, 1);
        assert_within(operations, draft.len(), passes);
    }

    /// Each node added requiring the one before, then removed: a removal waits for the later
    /// mention of what it removes, so the last pair goes first and each removal before it is
    /// freed by the one after. All of it goes in one pass over the draft, not one pass per link.
    #[test]
    fn cancellations_that_wait_on_each_other_cost_one_pass() {
        let mut draft = Vec::new();
        for at in 0..NODE_COUNT_MAX {
            let requires = match at {
                0 => String::new(),
                _ => format!("requires: [n_c{}]\n", at - 1),
            };
            draft.push(Mutation::AddNode {
                node: support::node(&format!(
                    "key: n_c{at}\nid: c{at}\nkind: action\ntitle: Leaf\n{requires}"
                )),
            });
            let edges = match at {
                0 => BTreeSet::default(),
                _ => BTreeSet::from([cairn_schema::Edge {
                    node: format!("n_c{at}").parse().unwrap(),
                    requires: format!("n_c{}", at - 1).parse().unwrap(),
                }]),
            };
            draft.push(Mutation::RemoveNode {
                removal: Removal {
                    node: format!("n_c{at}").parse().unwrap(),
                    descendants: BTreeSet::default(),
                    edges,
                    resources: BTreeSet::default(),
                    annotations: BTreeSet::default(),
                    participations: BTreeSet::default(),
                },
            });
        }
        let (left, operations, passes) = fold_operation_count(&draft);
        assert_eq!(left, 0, "{left} mutations left");
        assert_within(operations, draft.len(), passes);
    }

    /// A chain of nodes, each requiring the one before, removed first to last, each removal
    /// taking the edge of the next link with it: the removals find each node's tree and edges
    /// from what names it, not from the whole draft.
    #[test]
    fn a_chain_removed_in_order_costs_the_links() {
        let links: usize = 200;
        let keys: Vec<String> = (0..links).map(|at| format!("n_k{at}")).collect();
        let mut draft: Vec<Mutation> = keys
            .iter()
            .enumerate()
            .map(|(at, key)| {
                let requires = match at {
                    0 => String::new(),
                    _ => format!("requires: [{}]\n", keys[at - 1]),
                };
                let node = support::node(&format!(
                    "key: {key}\nid: k{at}\nkind: action\ntitle: Link\n{requires}"
                ));
                Mutation::AddNode { node }
            })
            .collect();
        draft.extend(keys.iter().enumerate().map(|(at, key)| {
            let edges = match keys.get(at + 1) {
                None => BTreeSet::default(),
                Some(next) => BTreeSet::from([cairn_schema::Edge {
                    node: next.parse().unwrap(),
                    requires: key.parse().unwrap(),
                }]),
            };
            Mutation::RemoveNode {
                removal: Removal {
                    node: key.parse().unwrap(),
                    descendants: BTreeSet::default(),
                    edges,
                    resources: BTreeSet::default(),
                    annotations: BTreeSet::default(),
                    participations: BTreeSet::default(),
                },
            }
        }));
        let (left, operations, passes) = fold_operation_count(&draft);
        assert_eq!(left, 0, "{left} mutations left");
        assert_within(operations, draft.len(), passes);
    }

    /// Leaves removed one by one while nodes that name many others require them: each
    /// removal finds the dependent that wires to it and checks the rest of that node, which a
    /// dependent's size must not make a pass over the draft.
    #[test]
    fn removing_leaves_that_hubs_require_costs_the_removals() {
        let pairs: usize = 100;
        let others: String = (1..17)
            .map(|at| format!("n_o{at}"))
            .collect::<Vec<_>>()
            .join(", ");
        let mut draft = Vec::new();
        for at in 0..pairs {
            draft.push(Mutation::AddNode {
                node: support::node(&format!(
                    "key: n_l{at}\nid: l{at}\nkind: action\ntitle: Leaf\n"
                )),
            });
            draft.push(Mutation::AddNode {
                node: support::node(&format!(
                    "key: n_b{at}\nid: b{at}\nkind: action\ntitle: Big\nrequires: [n_l{at}, {others}]\n"
                )),
            });
        }
        for at in 0..pairs {
            draft.push(Mutation::RemoveNode {
                removal: Removal {
                    node: format!("n_l{at}").parse().unwrap(),
                    descendants: BTreeSet::default(),
                    edges: BTreeSet::from([cairn_schema::Edge {
                        node: format!("n_b{at}").parse().unwrap(),
                        requires: format!("n_l{at}").parse().unwrap(),
                    }]),
                    resources: BTreeSet::default(),
                    annotations: BTreeSet::default(),
                    participations: BTreeSet::default(),
                },
            });
        }
        let (left, operations, passes) = fold_operation_count(&draft);
        assert_eq!(left, pairs, "the hubs stay, without the requirement");
        assert_within_naming(operations, draft.len(), pairs * 16, passes);
    }

    /// A node that names as many others as a node may hold.
    fn hub() -> cairn_schema::Node<cairn_schema::KeyRefs> {
        let requires: Vec<String> = (0..64).map(|at| format!("n_h{at}")).collect();
        support::node(&format!(
            "key: n_big\nid: big\nkind: action\ntitle: Big\nrequires: [{}]\n",
            requires.join(", ")
        ))
    }
}
