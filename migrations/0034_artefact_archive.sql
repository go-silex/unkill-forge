-- When a Manager archived the document; NULL while it is listed. Lists test it, access never does.
-- Nothing is archived by the migration, and the previous Worker ignores the column.
ALTER TABLE artefacts ADD COLUMN archived_at INTEGER;
