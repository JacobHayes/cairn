-- Store nanoseconds like the other timestamps. STRICT converts decimal text
-- losslessly and rejects malformed values rather than casting them to zero.

CREATE TABLE feedback_items_new (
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
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolved_by TEXT
) STRICT;

INSERT INTO feedback_items_new SELECT * FROM feedback_items;

-- Do not reuse ids of deleted items.
UPDATE sqlite_sequence SET seq = old.seq
FROM sqlite_sequence AS old
WHERE sqlite_sequence.name = 'feedback_items_new' AND old.name = 'feedback_items';

DROP TABLE feedback_items;
ALTER TABLE feedback_items_new RENAME TO feedback_items;

CREATE INDEX idx_feedback_items_status_id
    ON feedback_items(status, id DESC);
CREATE INDEX idx_feedback_items_author_id
    ON feedback_items(author_user, id DESC);
