//! SQLite persistence for user-submitted UI feedback items.

use cairn_schema::UserId;
use cairn_store::{
    ElementRect, FeedbackCategory, FeedbackCounts, FeedbackElement, FeedbackMode, FeedbackQuery,
    FeedbackRecord, FeedbackStatus, FeedbackUpdate, NewFeedbackRecord, StoreError, ViewportSize,
};
use rusqlite::Connection;
use rusqlite::types::Value;

use crate::sql::{Row, corrupt, execute, first, int, opt_text, opt_time, rows, text, time};

const SELECT_COLS: &str = "id, author_user, author_email, mode, page_url, route_path, \
    element_selector, element_tag, element_role, element_text, element_rect_json, \
    elements_json, viewport_json, category, comment, status, resolution_note, \
    created_at, resolved_at, resolved_by";

fn opt_json<T: serde::Serialize>(value: Option<&T>) -> Result<Value, StoreError> {
    match value {
        Some(inner) => serde_json::to_string(inner)
            .map(Value::Text)
            .map_err(|error| StoreError::Backend(error.to_string())),
        None => Ok(Value::Null),
    }
}

fn parse_opt_json<T: serde::de::DeserializeOwned>(
    raw: Option<String>,
    field: &str,
) -> Result<Option<T>, StoreError> {
    match raw {
        Some(text) => serde_json::from_str(&text)
            .map(Some)
            .map_err(|error| StoreError::Backend(format!("corrupt {field}: {error}"))),
        None => Ok(None),
    }
}

fn decode_row(row: &Row) -> Result<FeedbackRecord, StoreError> {
    let id = u64::try_from(row.int(0)?).map_err(|_| corrupt("feedback id is negative"))?;
    let element_rect: Option<ElementRect> = parse_opt_json(row.opt_text(10)?, "element_rect")?;
    let elements: Vec<FeedbackElement> =
        parse_opt_json(row.opt_text(11)?, "elements")?.unwrap_or_default();
    let viewport: Option<ViewportSize> = parse_opt_json(row.opt_text(12)?, "viewport")?;
    Ok(FeedbackRecord {
        id,
        author_user: row.parse(1)?,
        author_email: row.text(2)?,
        mode: row.parse::<FeedbackMode>(3)?,
        page_url: row.opt_text(4)?,
        route_path: row.opt_text(5)?,
        element_selector: row.opt_text(6)?,
        element_tag: row.opt_text(7)?,
        element_role: row.opt_text(8)?,
        element_text: row.opt_text(9)?,
        element_rect,
        elements,
        viewport,
        category: row.parse::<FeedbackCategory>(13)?,
        comment: row.text(14)?,
        status: row.parse::<FeedbackStatus>(15)?,
        resolution_note: row.opt_text(16)?,
        created_at: row.timestamp(17)?,
        resolved_at: row.opt_timestamp(18)?,
        resolved_by: row.opt_text(19)?,
    })
}

pub(crate) fn create(
    connection: &Connection,
    item: &NewFeedbackRecord,
) -> Result<FeedbackRecord, StoreError> {
    let elements_json = serde_json::to_string(&item.elements)
        .map_err(|error| StoreError::Backend(error.to_string()))?;
    execute(
        connection,
        "INSERT INTO feedback_items (
            author_user, author_email, mode, page_url, route_path,
            element_selector, element_tag, element_role, element_text,
            element_rect_json, elements_json, viewport_json,
            category, comment, status, created_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)",
        vec![
            text(&item.author_user),
            text(&item.author_email),
            text(item.mode.as_str()),
            opt_text(item.page_url.as_deref()),
            opt_text(item.route_path.as_deref()),
            opt_text(item.element_selector.as_deref()),
            opt_text(item.element_tag.as_deref()),
            opt_text(item.element_role.as_deref()),
            opt_text(item.element_text.as_deref()),
            opt_json(item.element_rect.as_ref())?,
            Value::Text(elements_json),
            opt_json(item.viewport.as_ref())?,
            text(item.category.as_str()),
            text(&item.comment),
            text(FeedbackStatus::Open.as_str()),
            time(item.created_at)?,
        ],
    )?;
    let id = u64::try_from(connection.last_insert_rowid())
        .map_err(|_| StoreError::Backend("negative feedback rowid".to_owned()))?;
    get(connection, id)?
        .ok_or_else(|| StoreError::Backend("inserted feedback item disappeared".to_owned()))
}

fn row_id(id: u64) -> Result<i64, StoreError> {
    i64::try_from(id).map_err(|_| StoreError::Backend("feedback id out of range".to_owned()))
}

pub(crate) fn get(connection: &Connection, id: u64) -> Result<Option<FeedbackRecord>, StoreError> {
    let sql = format!("SELECT {SELECT_COLS} FROM feedback_items WHERE id = ?1");
    let Some(row) = first(connection, &sql, vec![int(row_id(id)?)])? else {
        return Ok(None);
    };
    decode_row(&row).map(Some)
}

pub(crate) fn list(
    connection: &Connection,
    query: &FeedbackQuery,
) -> Result<Vec<FeedbackRecord>, StoreError> {
    let mut clauses = Vec::new();
    let mut params = Vec::new();
    if let Some(status) = query.status {
        params.push(text(status.as_str()));
        clauses.push(format!("status = ?{}", params.len()));
    }
    if let Some(author) = &query.author {
        params.push(text(author));
        clauses.push(format!("author_user = ?{}", params.len()));
    }
    let where_sql = if clauses.is_empty() {
        String::new()
    } else {
        format!("WHERE {}", clauses.join(" AND "))
    };
    params.push(int(query.limit));
    let sql = format!(
        "SELECT {SELECT_COLS} FROM feedback_items {where_sql} ORDER BY id DESC LIMIT ?{}",
        params.len()
    );
    rows(connection, &sql, params)?
        .iter()
        .map(decode_row)
        .collect()
}

pub(crate) fn count(
    connection: &Connection,
    author: Option<&UserId>,
) -> Result<FeedbackCounts, StoreError> {
    let (sql, params) = match author {
        Some(user) => (
            "SELECT status, COUNT(*) FROM feedback_items WHERE author_user = ?1 GROUP BY status",
            vec![text(user)],
        ),
        None => (
            "SELECT status, COUNT(*) FROM feedback_items GROUP BY status",
            Vec::new(),
        ),
    };
    let mut counts = FeedbackCounts::default();
    for row in rows(connection, sql, params)? {
        let status: FeedbackStatus = row.parse(0)?;
        let n = u32::try_from(row.int(1)?).unwrap_or(u32::MAX);
        match status {
            FeedbackStatus::Open => counts.open = n,
            FeedbackStatus::Resolved => counts.resolved = n,
        }
    }
    counts.total = counts.open.saturating_add(counts.resolved);
    Ok(counts)
}

pub(crate) fn update(
    connection: &Connection,
    id: u64,
    change: &FeedbackUpdate,
) -> Result<Option<FeedbackRecord>, StoreError> {
    let Some(mut record) = get(connection, id)? else {
        return Ok(None);
    };
    if let Some(status) = change.status {
        record.status = status;
        match status {
            FeedbackStatus::Resolved => {
                record.resolved_at = change.resolved_at;
                record.resolved_by.clone_from(&change.resolved_by);
            }
            FeedbackStatus::Open => {
                record.resolved_at = None;
                record.resolved_by = None;
            }
        }
    }
    if let Some(note) = &change.resolution_note {
        record.resolution_note.clone_from(note);
    }
    if let Some(comment) = &change.comment {
        record.comment.clone_from(comment);
    }
    if let Some(category) = change.category {
        record.category = category;
    }
    execute(
        connection,
        "UPDATE feedback_items SET status = ?1, resolution_note = ?2, comment = ?3, \
         category = ?4, resolved_at = ?5, resolved_by = ?6 WHERE id = ?7",
        vec![
            text(record.status.as_str()),
            opt_text(record.resolution_note.as_deref()),
            text(&record.comment),
            text(record.category.as_str()),
            opt_time(record.resolved_at)?,
            opt_text(record.resolved_by.as_deref()),
            int(row_id(id)?),
        ],
    )?;
    Ok(Some(record))
}

pub(crate) fn delete(connection: &Connection, id: u64) -> Result<bool, StoreError> {
    let changed = connection
        .execute("DELETE FROM feedback_items WHERE id = ?1", [row_id(id)?])
        .map_err(|error| StoreError::Backend(error.to_string()))?;
    Ok(changed > 0)
}
