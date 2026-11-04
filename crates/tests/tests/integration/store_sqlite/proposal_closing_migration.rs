//! Migration 0033 on a database from before proposals recorded who closed them: an applied
//! proposal is read back with its confirming user and the time of the apply, a discarded one
//! with whoever discarded it, one whose events a hard delete removed with no closing, and an
//! open one with none. Replaying the closing events gives the stored proposal, the closing
//! included.

#[cfg(test)]
mod closing {
    use std::path::PathBuf;

    use cairn_schema::{Proposal, Record, Write};
    use cairn_store::Store;
    use cairn_store::build::id;
    use cairn_store_sqlite::SqliteStore;

    const BEFORE: &str = r#"
        ALTER TABLE proposals DROP COLUMN closed_by;
        ALTER TABLE proposals DROP COLUMN closed_at;
        DELETE FROM schema_migrations WHERE version = 33;
        INSERT INTO proposals (id, destination_kind, destination_id, revision, status, title,
          description, destination_revision, mutations, items, proposing_agent, created_by,
          created_at)
        VALUES
          ('pr_applied', 'journey', 'j_one', 2, 'applied', 'A', NULL, 1, '[]', '[]', 'ag_helper', 'u_author', 1),
          ('pr_discarded', 'journey', 'j_one', 2, 'discarded', 'D', NULL, 1, '[]', '[]', NULL, 'u_author', 1),
          ('pr_lost', 'journey', 'j_one', 2, 'applied', 'L', NULL, 1, '[]', '[]', NULL, 'u_author', 1),
          ('pr_open', 'journey', 'j_one', 1, 'open', 'O', NULL, 1, '[]', '[]', NULL, 'u_author', 1);
        INSERT INTO events (seq, patch_id, ordinal, log_kind, log_id, event_type, actor_user, agent,
          confirming_user, subject, at, note, delta)
        VALUES
          (1, 'p_apply', 0, 'journey', 'j_one', 'proposal_applied', 'u_author', 'ag_helper',
           'u_confirmer', '{"proposal":"pr_applied"}', 1791288000123456789, NULL,
           '[{"put":{"proposal":{"id":"pr_applied","destination":{"journey":"j_one"},"revision":2,"status":"applied","draft":{"title":"A","destination_revision":1},"proposing_agent":"ag_helper","created_by":"u_author","created_at":"1970-01-01T00:00:00.000000001Z"}}}]'),
          (2, 'p_discard', 0, 'journey', 'j_one', 'proposal_discarded', 'u_discarder', NULL,
           NULL, '{"proposal":"pr_discarded"}', 1791288000000000000, NULL,
           '[{"put":{"proposal":{"id":"pr_discarded","destination":{"journey":"j_one"},"revision":2,"status":"discarded","draft":{"title":"D","destination_revision":1},"created_by":"u_author","created_at":"1970-01-01T00:00:00.000000001Z"}}}]');
    "#;

    /// The proposal the closing event's delta puts, as replay would read it.
    fn replayed(path: &std::path::Path, proposal: &str) -> Proposal {
        let delta: String = rusqlite::Connection::open(path)
            .unwrap()
            .query_row(
                "SELECT delta FROM events WHERE json_extract(subject, '$.proposal') = ?1",
                [proposal],
                |row| row.get(0),
            )
            .unwrap();
        let writes: Vec<Write> = serde_json::from_str(&delta).unwrap();
        writes
            .into_iter()
            .find_map(|write| match write {
                Write::Put(Record::Proposal(found)) => Some(found),
                _ => None,
            })
            .expect("the closing event puts the proposal")
    }

    #[test]
    fn closed_proposals_read_back_with_who_closed_them_and_when() {
        let root = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("proposal-closing-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("store.db");
        drop(SqliteStore::open(&path).unwrap());
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute_batch(BEFORE)
            .unwrap();

        let store = SqliteStore::open(&path).unwrap();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap();
        let closed = |key: &str| {
            runtime
                .block_on(store.proposal(&id(key)))
                .unwrap()
                .unwrap()
                .closed
        };
        let applied = closed("pr_applied").expect("an apply's event names who confirmed it");
        assert_eq!(
            applied.by,
            id("u_confirmer"),
            "the confirming user, not the author"
        );
        let discarded = closed("pr_discarded").expect("a discard's event names its actor");
        assert_eq!(discarded.by, id("u_discarder"));
        assert_eq!(applied.at.as_nanosecond(), 1_791_288_000_123_456_789);
        assert_eq!(discarded.at.as_nanosecond(), 1_791_288_000_000_000_000);
        for key in ["pr_applied", "pr_discarded"] {
            let stored = runtime.block_on(store.proposal(&id(key))).unwrap().unwrap();
            assert_eq!(
                replayed(&path, key),
                stored,
                "{key}: replay agrees with the row"
            );
        }
        assert_eq!(closed("pr_lost"), None, "no event, no closing");
        assert_eq!(closed("pr_open"), None);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
