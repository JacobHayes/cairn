//! Role inclusion column (migration 36): a database from before it opens, keeps its existing
//! roles with empty `includes`, and persists new roles with `includes` across a reopen.

#[cfg(test)]
mod role_includes_migration {
    use std::path::PathBuf;

    use cairn_schema::{BoundedSet, EventType, GraphRecord, KeyRefs, Role, Subject};
    use cairn_store::build::{action, create_journey, id, journey_graph, journey_patch, put_in};
    use cairn_store::{Document, LoadTarget, Store};
    use cairn_store_sqlite::SqliteStore;

    fn run<F: std::future::Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(future)
    }

    #[test]
    fn pre_36_database_gains_role_includes_column_and_round_trips() {
        let root = PathBuf::from(env!("CARGO_TARGET_TMPDIR"))
            .join(format!("role-includes-mig-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("store.db");
        let graph_id = journey_graph("j_one");

        run(async {
            let store = SqliteStore::open(&path).unwrap();
            let base = Role::<KeyRefs> {
                key: id("r_base"),
                id: id("base"),
                title: Some("Base".parse().unwrap()),
                multi: false,
                includes: BoundedSet::default(),
            };
            let create = create_journey("p_one", "j_one", vec![action("n_a", "a", None)])
                .event(
                    EventType::RoleChanged,
                    Subject::Role(id("r_base")),
                    vec![put_in(&graph_id, GraphRecord::Role(base))],
                )
                .commit();
            store.commit(create).await.unwrap();
        });

        // Put the file back as migration 35 left it.
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection
            .execute_batch(
                "ALTER TABLE roles DROP COLUMN includes; \
                 DELETE FROM schema_migrations WHERE version = 36;",
            )
            .unwrap();
        drop(connection);

        run(async {
            let store = SqliteStore::open(&path).unwrap();
            let Some(Document::Journey(loaded)) =
                store.load(&LoadTarget::Journey(id("j_one"))).await.unwrap()
            else {
                panic!("expected journey j_one");
            };
            let base = loaded.graph.roles.get(&id("r_base")).unwrap();
            assert!(base.includes.is_empty());

            // Write a multi role that includes r_base.
            let team = Role::<KeyRefs> {
                key: id("r_team"),
                id: id("team"),
                title: Some("Team".parse().unwrap()),
                multi: true,
                includes: BoundedSet::new([id("r_base")]).unwrap(),
            };
            let commit = journey_patch("p_two", "j_one", 1)
                .at(10)
                .event(
                    EventType::RoleChanged,
                    Subject::Role(id("r_team")),
                    vec![put_in(&graph_id, GraphRecord::Role(team.clone()))],
                )
                .commit();
            store.commit(commit).await.unwrap();
            drop(store);

            let reopened = SqliteStore::open(&path).unwrap();
            let Some(Document::Journey(reloaded)) = reopened
                .load(&LoadTarget::Journey(id("j_one")))
                .await
                .unwrap()
            else {
                panic!("expected journey j_one after reopen");
            };
            assert_eq!(reloaded.graph.roles.get(&id("r_team")), Some(&team));
        });

        std::fs::remove_dir_all(&root).unwrap();
    }
}
