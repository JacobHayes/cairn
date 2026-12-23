-- User-submitted UI feedback queue (page-level or multi-element DOM-anchored).

CREATE TABLE feedback_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    author_user TEXT NOT NULL,
    author_email TEXT NOT NULL,
    mode TEXT NOT NULL,
    page_url TEXT,
    route_path TEXT,
    element_selector TEXT,
    element_tag TEXT,
    element_role TEXT,
    element_text TEXT,
    element_rect_json TEXT,
    elements_json TEXT,
    viewport_json TEXT,
    category TEXT NOT NULL,
    comment TEXT NOT NULL,
    status TEXT NOT NULL,
    resolution_note TEXT,
    created_at TEXT NOT NULL,
    resolved_at TEXT,
    resolved_by TEXT
) STRICT;

CREATE INDEX idx_feedback_items_status_id
    ON feedback_items(status, id DESC);
CREATE INDEX idx_feedback_items_author_id
    ON feedback_items(author_user, id DESC);
