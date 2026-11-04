-- A route is its header and immutable numbered versions; pending changes live in proposals.
-- The code step before this one refused the upgrade if any unpublished route draft or open
-- draft-mutation proposal existed, and cleaned historical JSON; this drops the draft rows
-- and table.

DELETE FROM graphs WHERE kind = 'route_draft';

DROP TABLE IF EXISTS route_drafts;
