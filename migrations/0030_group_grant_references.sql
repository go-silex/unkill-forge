PRAGMA defer_foreign_keys = ON;

-- One grant model, two recipient shapes told apart by columns, never by a value prefix:
-- - a local group: `group_id`, with its foreign key and deletion cascade, as before;
-- - an application group reference: opaque `delegated_group` scoped to `delegated_instance`, with the
--   recipient affiliation recorded when granted. No group row, label or directory is stored, so deleting
--   a local group never reaches a reference, even one equal to its ID.
-- Deleting the artefact still removes both. The previous Worker keeps its named-column inserts, its
-- `ON CONFLICT (artefact_id, group_id)` upsert and its error for an unresolved group.

-- Nothing references artefact_grants, so the rebuild drops no other row.
CREATE TABLE _m0030_artefact_grants AS SELECT * FROM artefact_grants;
DROP TABLE artefact_grants;
CREATE TABLE artefact_grants (
  artefact_id TEXT NOT NULL REFERENCES artefacts(id) ON DELETE CASCADE,
  group_id TEXT REFERENCES groups(id) ON DELETE CASCADE,
  access TEXT NOT NULL CHECK (access IN ('reader', 'editor', 'manager')),
  granted_by TEXT NOT NULL REFERENCES members(id),
  granted_at INTEGER NOT NULL,
  delegated_instance TEXT,
  delegated_group TEXT,
  delegated_affiliation TEXT CHECK (delegated_affiliation IN ('internal', 'external')),
  -- The previous primary key, as a full constraint: an upsert naming it as conflict target matches only
  -- a non-partial index. NULL group IDs never conflict.
  UNIQUE (artefact_id, group_id),
  CHECK (CASE WHEN group_id IS NULL
    THEN coalesce(length(delegated_instance), 0) > 0 AND coalesce(length(delegated_group), 0) BETWEEN 1 AND 256
      AND delegated_affiliation IS NOT NULL AND (delegated_affiliation = 'internal' OR access = 'reader')
    ELSE delegated_instance IS NULL AND delegated_group IS NULL AND delegated_affiliation IS NULL END)
);
INSERT INTO artefact_grants (artefact_id, group_id, access, granted_by, granted_at)
SELECT artefact_id, group_id, access, granted_by, granted_at FROM _m0030_artefact_grants;
DROP TABLE _m0030_artefact_grants;
CREATE INDEX artefact_grants_group ON artefact_grants(group_id, artefact_id);
CREATE UNIQUE INDEX artefact_grants_delegated ON artefact_grants(delegated_instance, delegated_group, artefact_id)
WHERE group_id IS NULL;

-- A write that names no recipient keeps the error the previous primary key raised, which both Workers
-- map to an unknown or ineligible group.
CREATE TRIGGER grant_recipient_required BEFORE INSERT ON artefact_grants
WHEN NEW.group_id IS NULL AND NEW.delegated_group IS NULL
BEGIN
  SELECT RAISE(ABORT, 'NOT NULL constraint failed: artefact_grants.group_id');
END;
-- A reference keeps one affiliation across the grants that name it.
CREATE TRIGGER delegated_grant_affiliation BEFORE INSERT ON artefact_grants
WHEN NEW.group_id IS NULL AND EXISTS (SELECT 1 FROM artefact_grants
  WHERE group_id IS NULL AND delegated_instance = NEW.delegated_instance
    AND delegated_group = NEW.delegated_group AND delegated_affiliation IS NOT NEW.delegated_affiliation)
BEGIN
  SELECT RAISE(ABORT, 'Delegated group affiliation is immutable');
END;
-- Same bound as the provider's group description: at most 50 existing grants per artefact.
CREATE TRIGGER delegated_grant_limit AFTER INSERT ON artefact_grants
WHEN NEW.group_id IS NULL AND (SELECT count(*) FROM artefact_grants
  WHERE artefact_id = NEW.artefact_id AND group_id IS NULL AND delegated_instance = NEW.delegated_instance) > 50
BEGIN
  SELECT RAISE(ABORT, 'Too many delegated group grants');
END;
-- Only the role and its grantor change; a delegated grant never changes recipient or shape.
CREATE TRIGGER delegated_grant_immutable
BEFORE UPDATE OF group_id, delegated_instance, delegated_group, delegated_affiliation ON artefact_grants
WHEN (OLD.group_id IS NULL OR NEW.group_id IS NULL) AND (NEW.group_id IS NOT OLD.group_id
  OR NEW.delegated_instance IS NOT OLD.delegated_instance OR NEW.delegated_group IS NOT OLD.delegated_group
  OR NEW.delegated_affiliation IS NOT OLD.delegated_affiliation)
BEGIN
  SELECT RAISE(ABORT, 'Delegated grant recipients are immutable');
END;
