//! Feedback timestamps survive the upgrade from text and round-trip through SQLite.

#[cfg(test)]
mod feedback {
    use std::path::{Path, PathBuf};

    use cairn_store::build::id;
    use cairn_store::{
        FeedbackCategory, FeedbackMode, FeedbackStatus, FeedbackStore, FeedbackUpdate,
        NewFeedbackRecord,
    };
    use cairn_store_sqlite::SqliteStore;
    use jiff::Timestamp;

    fn seed_at_migration_28(path: &Path) {
        drop(SqliteStore::open(path).unwrap());
        let connection = rusqlite::Connection::open(path).unwrap();
        connection
            .execute_batch(
                "DROP TABLE feedback_items; DELETE FROM schema_migrations WHERE version = 29;",
            )
            .unwrap();
        connection
            .execute_batch(include_str!(
                "../../../../store-sqlite/src/migrations/0028_feedback.sql"
            ))
            .unwrap();
        connection
            .execute_batch(
                "INSERT INTO feedback_items
                    (id, author_user, author_email, mode, category, comment, status, created_at, resolved_at)
                 VALUES (1, 'u_ann', 'ann@example.org', 'page', 'ux', 'old', 'resolved',
                         '1798082069686003417', '1798082069686003418');
                 UPDATE sqlite_sequence SET seq = 5 WHERE name = 'feedback_items';",
            )
            .unwrap();
    }

    #[tokio::test]
    async fn feedback_timestamps_survive_upgrade_and_reopen() {
        let root = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("feedback-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("store.db");
        seed_at_migration_28(&path);

        let created = Timestamp::from_nanosecond(1_798_082_069_686_003_417).unwrap();
        let resolved = Timestamp::from_nanosecond(1_798_082_069_686_003_418).unwrap();
        let store = SqliteStore::open(&path).unwrap();
        let old = store.feedback(1).await.unwrap().unwrap();
        assert_eq!(old.created_at, created);
        assert_eq!(old.resolved_at, Some(resolved));

        let item = store
            .create_feedback(NewFeedbackRecord {
                author_user: id("u_ann"),
                author_email: "ann@example.org".to_owned(),
                mode: FeedbackMode::Page,
                page_url: None,
                route_path: None,
                element_selector: None,
                element_tag: None,
                element_role: None,
                element_text: None,
                element_rect: None,
                elements: Vec::new(),
                viewport: None,
                category: FeedbackCategory::Ux,
                comment: "new".to_owned(),
                created_at: created,
            })
            .await
            .unwrap();
        assert_eq!(item.id, 6);
        assert_eq!(item.created_at, created);
        assert_eq!(item.resolved_at, None);
        store
            .update_feedback(
                item.id,
                FeedbackUpdate {
                    status: Some(FeedbackStatus::Resolved),
                    resolved_at: Some(resolved),
                    resolved_by: Some("u_ann".to_owned()),
                    ..FeedbackUpdate::default()
                },
            )
            .await
            .unwrap();
        drop(store);
        let reopened = SqliteStore::open(&path).unwrap();
        let saved = reopened.feedback(item.id).await.unwrap().unwrap();
        assert_eq!(saved.created_at, created);
        assert_eq!(saved.resolved_at, Some(resolved));
        drop(reopened);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
