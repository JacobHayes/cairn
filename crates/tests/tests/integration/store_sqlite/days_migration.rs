//! Migration 0031 on a database from before days answers (the one frozen at migration 13, with
//! rows added to it, taken up by every migration since): the nodes and answers it held read back
//! as they were, and the identities an answer names are still found by them.

#[cfg(test)]
mod days {
    use std::path::PathBuf;

    use cairn_schema::{AnswerValue, KeyRefs, Node};
    use cairn_store::build::{id, node};
    use cairn_store::{Document, LoadTarget, Store};
    use cairn_store_sqlite::SqliteStore;
    use serde_json::json;

    const DUMP: &str = include_str!("at_migration_13.sql");

    const ROWS: &str = r#"
        INSERT INTO nodes (graph_id, key, id, kind, title, description, weight, help, prompt, answer_type, feeds_milestone)
          VALUES ('journey/j_one', 'n_date', 'date', 'decision', 'Date', 'Pick it.', 7, 'Soon.', 'When?', 'date', 'n_gate');
        INSERT INTO nodes (graph_id, key, id, kind, title, prompt, answer_type, fills_role)
          VALUES ('journey/j_one', 'n_lead', 'lead', 'decision', 'Lead', 'Who?', 'identity', 'r_lead');
        INSERT INTO nodes (graph_id, key, id, kind, title, description, estimate, requires_note)
          VALUES ('journey/j_one', 'n_plan', 'plan', 'action', 'Plan', 'Do it.', 4, 1);
        INSERT INTO answers (graph_id, decision, answer_type, value)
          VALUES ('journey/j_one', 'n_date', 'date', '{"date":"2026-11-20"}');
        INSERT INTO answers (graph_id, decision, answer_type, value)
          VALUES ('journey/j_one', 'n_lead', 'identity', '{"identity":"who_lead"}');
        INSERT INTO answer_identities (graph_id, decision, identity)
          VALUES ('journey/j_one', 'n_lead', 'who_lead');
    "#;

    /// The nodes `ROWS` adds, as they must read back.
    fn expected_nodes() -> [serde_json::Value; 3] {
        [
            json!({"key": "n_date", "id": "date", "kind": "decision", "title": "Date",
                "description": "Pick it.", "weight": 7, "help": "Soon.", "prompt": "When?",
                "answer_type": "date", "feeds_milestone": "n_gate"}),
            json!({"key": "n_lead", "id": "lead", "kind": "decision", "title": "Lead",
                "prompt": "Who?", "answer_type": "identity", "fills_role": "r_lead"}),
            json!({"key": "n_plan", "id": "plan", "kind": "action", "title": "Plan",
                "description": "Do it.", "estimate": 4, "requires_note": true}),
        ]
    }

    #[test]
    fn a_database_from_before_days_reads_back_as_it_was() {
        let root =
            PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join(format!("days-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("store.db");
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection.execute_batch(DUMP).unwrap();
        connection.execute_batch(ROWS).unwrap();
        let count = |table: &str| -> usize {
            let rows: i64 = connection
                .query_row(
                    &format!("SELECT count(*) FROM {table} WHERE graph_id = 'journey/j_one'"),
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            usize::try_from(rows).unwrap()
        };
        let (nodes, answers) = (count("nodes"), count("answers"));
        drop(connection);

        let store = SqliteStore::open(&path).unwrap();
        let loaded = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(store.load(&LoadTarget::Journey(id("j_one"))))
            .unwrap();
        let Some(Document::Journey(journey)) = loaded else {
            panic!("the journey survives: {loaded:?}");
        };
        let graph = journey.graph;
        // Each node reads back whole: a column the upgrade dropped or moved shows here.
        let expected = expected_nodes();
        for wanted in expected {
            let key = wanted["key"].as_str().unwrap().to_owned();
            let read: &Node<KeyRefs> = graph.nodes.get(&id(&key)).unwrap();
            assert_eq!(
                serde_json::to_value(read).unwrap(),
                serde_json::to_value(node(wanted)).unwrap(),
                "{key}"
            );
        }
        assert_eq!(graph.nodes.len(), nodes, "no node is added or lost");
        assert_eq!(
            graph.state.answers.len(),
            answers,
            "no answer is added or lost"
        );
        assert_eq!(
            graph.state.answers[&id("n_lead")],
            AnswerValue::Identity(id("who_lead"))
        );
        assert_eq!(
            graph.state.answers[&id("n_date")],
            AnswerValue::Date("2026-11-20".parse().unwrap()),
            "the date an answer held is the date it reads back as"
        );
        let named: i64 = rusqlite::Connection::open(&path)
            .unwrap()
            .query_row(
                "SELECT count(*) FROM answer_identities WHERE identity = 'who_lead'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            named, 1,
            "the identity an answer names is still found by it"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }
}
