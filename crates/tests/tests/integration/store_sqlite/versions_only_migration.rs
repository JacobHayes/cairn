//! Migration 34 (`0034_versions_only`): refuses to upgrade a database that still holds an
//! unpublished route draft or an open proposal with removed draft mutations, and migrates a
//! clean pre-34 database by dropping `route_drafts` while keeping routes, versions, and
//! historical events/proposals readable.

#[cfg(test)]
mod versions_only {
    use std::path::{Path, PathBuf};

    use cairn_schema::{Mutation, ReviewItem, RouteId, VersionNumber, Write};
    use cairn_store::{Document, LoadTarget, Store};
    use cairn_store_sqlite::SqliteStore;

    const DUMP: &str = include_str!("at_migration_13.sql");

    fn run<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(future)
    }

    fn seed(name: &str, extra: &str) -> PathBuf {
        let root = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("versions-only-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("store.db");
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection.execute_batch(DUMP).unwrap();
        connection.execute_batch(extra).unwrap();
        path
    }

    fn table_exists(path: &Path, table: &str) -> bool {
        let connection = rusqlite::Connection::open(path).unwrap();
        connection
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
                [table],
                |row| row.get::<_, i64>(0),
            )
            .unwrap()
            == 1
    }

    #[test]
    fn an_unpublished_route_draft_blocks_migration_with_an_actionable_error() {
        let path = seed(
            "open-draft",
            r"
            INSERT INTO routes VALUES ('r_wip', 1, 'Work in progress', NULL, 0, 'process');
            INSERT INTO route_drafts VALUES ('r_wip', NULL);
            INSERT INTO graphs (id, kind, route_id) VALUES ('draft/r_wip', 'route_draft', 'r_wip');
            ",
        );
        let error = SqliteStore::open(&path).unwrap_err().to_string();
        assert!(
            error.contains("r_wip") && error.contains("publish or discard"),
            "{error}"
        );
        assert!(
            table_exists(&path, "route_drafts"),
            "failed migration rolls back and keeps route_drafts intact"
        );
    }

    #[test]
    fn an_open_proposal_with_draft_mutations_blocks_migration() {
        let path = seed(
            "open-proposal",
            r#"
            INSERT INTO proposals VALUES (
                'pr_draft_op', 'route', 'r_launch', 1, 'open', 'Old draft op', NULL, 2,
                '[{"op":"open_draft","source":"edit"},{"op":"publish_draft"}]',
                '[]', NULL, 'u_lead', 1791288000000000000
            );
            "#,
        );
        let error = SqliteStore::open(&path).unwrap_err().to_string();
        assert!(
            error.contains("pr_draft_op") && error.contains("apply or discard"),
            "{error}"
        );
        assert!(table_exists(&path, "route_drafts"));
    }

    #[test]
    fn a_database_without_open_drafts_migrates_cleanly_to_version_34() {
        let path = seed(
            "clean",
            r#"
            INSERT INTO events VALUES (
                70, 'p_hist', 0, 'route', 'r_launch', 'draft_opened', 'u_lead', NULL, NULL,
                '{"route":"r_launch"}', 1791288000000000070, NULL,
                '[{"put":{"route_draft":{"route":"r_launch","extends":1}}}]'
            );
            INSERT INTO proposals VALUES (
                'pr_closed', 'route', 'r_launch', 2, 'applied', 'Past draft', NULL, 2,
                '[{"op":"open_draft","source":"edit"},{"op":"publish_draft"}]',
                '[{"item":"violation","violation":{"code":"draft_exists","at":{"route":"r_launch"},"message":"open"}}]',
                NULL, 'u_lead', 1791288000000000000
            );
            "#,
        );
        run(async {
            let store = SqliteStore::open(&path).unwrap();
            assert!(!table_exists(&path, "route_drafts"));

            let route_id: RouteId = cairn_store::build::id("r_launch");
            let Some(Document::Route(route)) = store
                .load(&LoadTarget::Route(route_id.clone()))
                .await
                .unwrap()
            else {
                panic!("r_launch should load after migration 34");
            };
            assert!(route.versions.contains(&VersionNumber::FIRST));

            let Some(Document::RouteVersion(version)) = store
                .load(&LoadTarget::RouteVersion {
                    route: route_id,
                    version: VersionNumber::FIRST,
                })
                .await
                .unwrap()
            else {
                panic!("r_launch v1 should load after migration 34");
            };
            assert_eq!(version.graph.nodes.len(), 1);

            let connection = rusqlite::Connection::open(&path).unwrap();
            let mut stmt = connection.prepare("SELECT delta FROM events").unwrap();
            for row in stmt.query_map([], |row| row.get::<_, String>(0)).unwrap() {
                serde_json::from_str::<Vec<Write>>(&row.unwrap())
                    .expect("every historical event delta deserializes");
            }
            let mut stmt = connection
                .prepare("SELECT mutations, items FROM proposals")
                .unwrap();
            for row in stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })
                .unwrap()
            {
                let (mutations, items) = row.unwrap();
                serde_json::from_str::<Vec<Mutation>>(&mutations)
                    .expect("every stored proposal's mutations deserialize");
                serde_json::from_str::<Vec<ReviewItem>>(&items)
                    .expect("every stored proposal's items deserialize");
            }
        });
    }
}
