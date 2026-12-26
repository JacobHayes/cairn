//! Numbered migrations, embedded in the binary and applied in order inside one transaction
//! when a store opens (ARCHITECTURE, Backends). The database is put in WAL mode first, so no
//! read waits on the writer.
//!
//! The first migration is 13: the schema the Turso store's migrations 1 to 13 left, as one
//! file. A database converted from a release on that store records 1 to 13 or later and
//! takes the migrations after what it records; one that stopped short of 13 is refused,
//! since only the Turso store could bring it there
//! (decisions/2026-10-21-the-store-is-sqlite-with-one-writer.md).

use cairn_store::StoreError;
use rusqlite::Connection;
use serde_json::Value;

use crate::sql::{SqlError, execute, int, rows};
use crate::stored_json::{column, failed};

/// One step of a migration: statements, or code for what SQL cannot tell apart (JSON whose
/// tags and keys sit among text a person wrote).
pub(crate) enum Step {
    Sql(&'static str),
    MilestoneDone,
    DeletedIds,
    Reason,
    EvidenceGuards,
    FinishRevisions,
    CompleteAnyway,
    Pointer,
    OneRoute,
    PlainStages,
    ProposalClosing,
    NoOpenRouteDrafts,
}

/// The first migration this store applies.
const FIRST: u32 = 13;

/// Every migration, numbered from [`FIRST`], in order. A migration is never edited once
/// released; a change is a new one. It is a list of steps run in one transaction with its
/// number.
pub(crate) const MIGRATIONS: [(u32, &[Step]); 24] = [
    (
        FIRST,
        &[Step::Sql(include_str!("migrations/0013_schema.sql"))],
    ),
    (
        14,
        &[
            Step::MilestoneDone,
            Step::Sql(include_str!("migrations/0014_milestone_done.sql")),
        ],
    ),
    (
        15,
        &[Step::Sql(include_str!(
            "migrations/0015_event_positions.sql"
        ))],
    ),
    (
        16,
        &[
            Step::DeletedIds,
            Step::Sql(include_str!("migrations/0016_deleted_ids.sql")),
        ],
    ),
    (17, &[Step::Sql(include_str!("migrations/0017_tour.sql"))]),
    (
        18,
        &[Step::Sql(include_str!(
            "migrations/0018_journey_owners.sql"
        ))],
    ),
    (
        19,
        &[
            Step::Reason,
            Step::Sql(include_str!("migrations/0019_reason.sql")),
        ],
    ),
    (
        20,
        &[Step::Sql(include_str!("migrations/0020_checklists.sql"))],
    ),
    (
        21,
        &[
            Step::EvidenceGuards,
            Step::Sql(include_str!("migrations/0021_evidence_guards.sql")),
        ],
    ),
    (
        22,
        &[
            Step::Sql(include_str!("migrations/0022_finish_revisions.sql")),
            Step::FinishRevisions,
            Step::Sql(include_str!("migrations/0022_reopen_days.sql")),
        ],
    ),
    (23, &[Step::CompleteAnyway]),
    (
        24,
        &[Step::Sql(include_str!("migrations/0024_receipts.sql"))],
    ),
    (
        25,
        &[
            Step::Pointer,
            Step::Sql(include_str!("migrations/0025_pointer.sql")),
        ],
    ),
    (
        26,
        &[
            Step::Sql(include_str!("migrations/0026_node_pointer.sql")),
            Step::OneRoute,
            Step::Sql(include_str!("migrations/0026_one_route.sql")),
        ],
    ),
    (
        27,
        &[
            Step::PlainStages,
            Step::Sql(include_str!("migrations/0027_plain_stages.sql")),
        ],
    ),
    (
        28,
        &[Step::Sql(include_str!("migrations/0028_feedback.sql"))],
    ),
    (
        29,
        &[Step::Sql(include_str!(
            "migrations/0029_feedback_timestamps.sql"
        ))],
    ),
    (
        30,
        &[Step::Sql(include_str!(
            "migrations/0030_identity_journey.sql"
        ))],
    ),
    (
        31,
        &[Step::Sql(include_str!("migrations/0031_days_answers.sql"))],
    ),
    (
        32,
        &[Step::Sql(include_str!(
            "migrations/0032_login_emails_email.sql"
        ))],
    ),
    (
        33,
        &[
            Step::Sql(include_str!("migrations/0033_proposal_closing.sql")),
            Step::ProposalClosing,
        ],
    ),
    (
        34,
        &[
            Step::NoOpenRouteDrafts,
            Step::Sql(include_str!("migrations/0034_versions_only.sql")),
        ],
    ),
    (
        35,
        &[Step::Sql(include_str!("migrations/0035_includes.sql"))],
    ),
    (
        36,
        &[Step::Sql(include_str!("migrations/0036_role_includes.sql"))],
    ),
];

/// Puts the database in WAL mode and applies the migrations it lacks.
pub(crate) fn run(connection: &Connection) -> Result<(), StoreError> {
    let mode: String = connection
        .query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0))
        .map_err(|error| StoreError::Backend(error.to_string()))?;
    if mode != "wal" {
        return Err(StoreError::Backend(format!(
            "the database did not take WAL mode (it is in {mode:?})"
        )));
    }
    execute(
        connection,
        "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY) STRICT",
        Vec::new(),
    )?;
    let recorded: Vec<i64> = rows(
        connection,
        "SELECT version FROM schema_migrations",
        Vec::new(),
    )?
    .iter()
    .map(|row| row.int(0))
    .collect::<Result<_, _>>()?;
    if !recorded.is_empty() && !recorded.contains(&i64::from(FIRST)) {
        return Err(StoreError::Backend(format!(
            "the database's schema predates this release (its last migration is {:?}); bring \
             it up to date with an earlier release first, then convert it",
            recorded.iter().max()
        )));
    }
    let pending: Vec<_> = MIGRATIONS
        .iter()
        .filter(|(number, _)| !recorded.contains(&i64::from(*number)))
        .collect();
    if pending.is_empty() {
        return Ok(());
    }
    execute(connection, "BEGIN IMMEDIATE", Vec::new())?;
    for (number, steps) in pending {
        let applied = steps
            .iter()
            .try_for_each(|step| match step {
                Step::Sql(sql) => connection.execute_batch(sql).map_err(SqlError::from),
                Step::MilestoneDone => crate::to_done::run(connection),
                Step::DeletedIds => crate::to_deleted_ids::run(connection),
                Step::Reason => crate::to_reason::run(connection),
                Step::EvidenceGuards => crate::to_evidence_guards::run(connection),
                Step::FinishRevisions => crate::to_finish_revisions::run(connection),
                Step::CompleteAnyway => crate::to_complete_anyway::run(connection),
                Step::Pointer => crate::to_pointer::run(connection),
                Step::OneRoute => crate::to_one_route::run(connection),
                Step::PlainStages => crate::to_plain_stages::run(connection),
                Step::ProposalClosing => crate::to_proposal_closing::run(connection),
                Step::NoOpenRouteDrafts => no_open_route_drafts(connection),
            })
            .and_then(|()| {
                execute(
                    connection,
                    "INSERT INTO schema_migrations (version) VALUES (?1)",
                    vec![int(*number)],
                )
            });
        if let Err(error) = applied {
            // intentional-discard: best-effort rollback before returning migration error
            let _ = execute(connection, "ROLLBACK", Vec::new());
            return Err(StoreError::Backend(format!(
                "migration {number}: {error:?}"
            )));
        }
    }
    execute(connection, "COMMIT", Vec::new())?;
    Ok(())
}

/// Removed draft mutations that cannot remain in open proposals or deserialize from history.
const GONE_DRAFT_OPS: [&str; 3] = ["open_draft", "publish_draft", "discard_draft"];

/// Refuses migration 34 if any unpublished route draft or open draft-mutation proposal exists,
/// and strips removed draft writes, mutations and violations from historical JSON so stored
/// events and closed proposals keep deserializing.
fn no_open_route_drafts(connection: &Connection) -> Result<(), SqlError> {
    let has_table = !rows(
        connection,
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'route_drafts'",
        Vec::new(),
    )?
    .is_empty();
    let draft_query = if has_table {
        "SELECT route_id FROM route_drafts \
         UNION SELECT route_id FROM graphs WHERE kind = 'route_draft' AND route_id IS NOT NULL \
         ORDER BY 1"
    } else {
        "SELECT route_id FROM graphs WHERE kind = 'route_draft' AND route_id IS NOT NULL ORDER BY 1"
    };
    let drafts: Vec<String> = rows(connection, draft_query, Vec::new())?
        .iter()
        .map(|row| row.text(0).map_err(failed))
        .collect::<Result<_, _>>()?;
    if !drafts.is_empty() {
        return Err(SqlError::Other(format!(
            "unpublished route drafts exist for routes: {}; publish or discard those route drafts before upgrading",
            drafts.join(", ")
        )));
    }
    let mut draft_proposals = Vec::new();
    for row in rows(
        connection,
        "SELECT id, mutations FROM proposals WHERE status = 'open' ORDER BY id",
        Vec::new(),
    )? {
        let id = row.text(0).map_err(failed)?;
        let raw = row.text(1).map_err(failed)?;
        let parsed: Value = serde_json::from_str(&raw)
            .map_err(|error| SqlError::Other(format!("stored JSON: {error}")))?;
        if parsed.as_array().is_some_and(|list| {
            list.iter().any(|mutation| {
                mutation
                    .get("op")
                    .and_then(Value::as_str)
                    .is_some_and(|op| GONE_DRAFT_OPS.contains(&op))
            })
        }) {
            draft_proposals.push(id);
        }
    }
    if !draft_proposals.is_empty() {
        return Err(SqlError::Other(format!(
            "open proposals contain removed route-draft mutations: {}; apply or discard those proposals before upgrading",
            draft_proposals.join(", ")
        )));
    }
    column(
        connection,
        "proposals",
        "id",
        &["mutations", "items"],
        strip_draft_json,
    )?;
    column(connection, "events", "seq", &["delta"], strip_draft_delta)
}

fn mentions_route_draft(value: &Value) -> bool {
    match value {
        Value::Object(map) => {
            map.contains_key("route_draft") || map.values().any(mentions_route_draft)
        }
        Value::Array(items) => items.iter().any(mentions_route_draft),
        _ => false,
    }
}

fn strip_draft_json(value: &mut Value) -> bool {
    match value {
        Value::Array(items) => {
            let before = items.len();
            items.retain(|item| {
                let gone_op = item
                    .get("op")
                    .and_then(Value::as_str)
                    .is_some_and(|op| GONE_DRAFT_OPS.contains(&op));
                let gone_violation = item.get("item").and_then(Value::as_str) == Some("violation")
                    && item
                        .pointer("/violation/code")
                        .and_then(Value::as_str)
                        .is_some_and(|code| code == "draft_exists" || code == "no_draft");
                !gone_op && !gone_violation
            });
            let mut changed = items.len() != before;
            for item in items {
                changed |= strip_draft_json(item);
            }
            changed
        }
        Value::Object(map) => map
            .values_mut()
            .fold(false, |changed, v| changed | strip_draft_json(v)),
        _ => false,
    }
}

fn strip_draft_delta(delta: &mut Value) -> bool {
    let mut changed = false;
    if let Value::Array(writes) = delta {
        let before = writes.len();
        writes.retain(|write| !mentions_route_draft(write));
        changed = writes.len() != before;
    }
    strip_draft_json(delta) | changed
}
