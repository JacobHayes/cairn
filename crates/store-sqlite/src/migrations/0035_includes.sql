-- A21: a route group may include another route, copied under it when a journey starts.
ALTER TABLE nodes ADD COLUMN includes TEXT
    CHECK (includes IS NULL OR kind = 'group');
CREATE INDEX nodes_includes ON nodes (includes) WHERE includes IS NOT NULL;
