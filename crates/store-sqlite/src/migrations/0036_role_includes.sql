-- A6: a multi-valued role may include other roles (one level deep), stored as a JSON array of role keys.
ALTER TABLE roles ADD COLUMN includes TEXT
    CHECK (includes IS NULL OR json_valid(includes));
