ALTER TABLE members ADD COLUMN affiliation TEXT NOT NULL DEFAULT 'internal'
  CHECK (affiliation = 'internal' OR (affiliation = 'external' AND kind = 'human' AND role = 'viewer'));
ALTER TABLE invites ADD COLUMN affiliation TEXT NOT NULL DEFAULT 'internal'
  CHECK (affiliation = 'internal' OR (affiliation = 'external' AND role = 'viewer'));

ALTER TABLE artefacts ADD COLUMN owner_id TEXT REFERENCES members(id);
ALTER TABLE artefacts ADD COLUMN internal_access TEXT NOT NULL DEFAULT 'editor'
  CHECK (internal_access IN ('none', 'reader', 'editor', 'manager'));
UPDATE artefacts SET owner_id = created_by;
CREATE INDEX artefacts_owner ON artefacts(owner_id);

-- The previous Worker still inserts artefacts without an owner.
CREATE TRIGGER default_artefact_owner AFTER INSERT ON artefacts
WHEN NEW.owner_id IS NULL
BEGIN
  UPDATE artefacts SET owner_id = NEW.created_by WHERE id = NEW.id;
END;

-- Old flashes use the stored role and were only issued to internal members.
ALTER TABLE ui_flashes ADD COLUMN affiliation TEXT NOT NULL DEFAULT 'internal'
  CHECK (affiliation IN ('internal', 'external'));

ALTER TABLE ui_flashes ADD COLUMN artefact_id TEXT;
UPDATE api_tokens SET revoked_at = unixepoch('subsec') * 1000
WHERE revoked_at IS NULL AND member_id IN (SELECT id FROM members WHERE kind = 'human' AND role = 'viewer');

-- Prevent dormant tokens after either an old-Worker downgrade or a change to external.
CREATE TRIGGER revoke_viewer_tokens AFTER UPDATE OF role, affiliation ON members
WHEN NEW.kind = 'human' AND NEW.role = 'viewer'
  AND (OLD.role <> 'viewer' OR (NEW.affiliation = 'external' AND OLD.affiliation <> 'external'))
BEGIN
  UPDATE api_tokens SET revoked_at = unixepoch('subsec') * 1000
  WHERE member_id = NEW.id AND revoked_at IS NULL;
END;
