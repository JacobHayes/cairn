-- Who applied or discarded a proposal, and when. The columns are filled by the step that
-- follows (to_proposal_closing): a closed proposal's closing is read back from the event that
-- closed it. One whose events a hard delete removed has none.

ALTER TABLE proposals ADD COLUMN closed_by TEXT;
ALTER TABLE proposals ADD COLUMN closed_at INTEGER;
