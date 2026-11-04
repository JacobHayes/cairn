-- The journey an identity is kept to: only that journey names the person, and they go with it.
-- Existing rows stay shared (no journey).

ALTER TABLE identities ADD COLUMN journey TEXT CHECK (journey IS NULL OR length(journey) > 0);
