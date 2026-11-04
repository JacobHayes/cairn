//! The code step of migration 31: a closed proposal records who closed it and when, the
//! confirming user of an apply or the actor of a discard, and the time of the event. The
//! closing events are read in one pass. Each fills its proposal's two new columns, and its
//! delta's after-state of the proposal gains the same `closed`, so replaying the events agrees
//! with the stored proposal. A proposal whose closing event a hard delete removed keeps none.

use rusqlite::Connection;
use serde_json::{Value, json};

use crate::sql::{SqlError, execute, int, rows, text, timestamp};
use crate::stored_json::failed;

/// Adds `closed` to the proposal records `delta` puts for `proposal`.
fn close(delta: &mut Value, proposal: &str, closed: &Value) {
    for write in delta.as_array_mut().into_iter().flatten() {
        let Some(put) = write
            .pointer_mut("/put/proposal")
            .and_then(Value::as_object_mut)
        else {
            continue;
        };
        if put.get("id").and_then(Value::as_str) == Some(proposal) {
            put.insert("closed".to_owned(), closed.clone());
        }
    }
}

/// Runs the step over every closing event.
pub(crate) fn run(connection: &Connection) -> Result<(), SqlError> {
    let events = rows(
        connection,
        "SELECT seq, event_type, subject, actor_user, confirming_user, at, delta FROM events \
         WHERE event_type IN ('proposal_applied', 'proposal_discarded') ORDER BY seq",
        Vec::new(),
    )?;
    for event in events {
        let subject: Value = serde_json::from_str(&event.text(2).map_err(failed)?)
            .map_err(|error| SqlError::Other(format!("stored JSON: {error}")))?;
        let Some(proposal) = subject.get("proposal").and_then(Value::as_str) else {
            continue;
        };
        let by = if event.text(1).map_err(failed)? == "proposal_applied" {
            event.opt_text(4)
        } else {
            event.opt_text(3)
        }
        .map_err(failed)?;
        let Some(by) = by else { continue };
        let at = event.int(5).map_err(failed)?;
        let closed = json!({
            "by": by,
            "at": serde_json::to_value(timestamp(at).map_err(failed)?)
                .map_err(|error| SqlError::Other(format!("timestamp: {error}")))?,
        });
        let mut delta: Value = serde_json::from_str(&event.text(6).map_err(failed)?)
            .map_err(|error| SqlError::Other(format!("stored JSON: {error}")))?;
        close(&mut delta, proposal, &closed);
        execute(
            connection,
            "UPDATE events SET delta = ?1 WHERE seq = ?2",
            vec![text(&delta.to_string()), int(event.int(0).map_err(failed)?)],
        )?;
        execute(
            connection,
            "UPDATE proposals SET closed_by = ?1, closed_at = ?2 WHERE id = ?3 AND status <> 'open'",
            vec![text(&by), int(at), text(proposal)],
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_closed_proposals_own_record_gains_the_closing() {
        let closed = json!({"by": "u_a", "at": "2026-11-04T12:00:00Z"});
        let mut delta = json!([
            {"put": {"proposal": {"id": "pr_a", "status": "applied"}}},
            {"put": {"proposal": {"id": "pr_b", "status": "open"}}},
            {"remove": {"proposal": {"id": "pr_a"}}},
        ]);
        close(&mut delta, "pr_a", &closed);
        assert_eq!(delta[0]["put"]["proposal"]["closed"], closed);
        assert!(delta[1]["put"]["proposal"].get("closed").is_none());
    }
}
