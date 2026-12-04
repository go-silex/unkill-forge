CREATE TABLE groups (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (length(slug) BETWEEN 1 AND 64
    AND slug NOT GLOB '*[^a-z0-9-]*' AND slug NOT GLOB '-*' AND slug NOT GLOB '*-'),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  affiliation TEXT NOT NULL CHECK (affiliation IN ('internal', 'external')),
  provider TEXT,
  created_by TEXT NOT NULL REFERENCES members(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE group_members (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id),
  added_by TEXT REFERENCES members(id),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, member_id)
);
CREATE INDEX group_members_member ON group_members(member_id, group_id);

CREATE TABLE group_managers (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id),
  added_by TEXT NOT NULL REFERENCES members(id),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, member_id)
);
CREATE INDEX group_managers_member ON group_managers(member_id, group_id);

-- The prior Worker omits provenance; its invitations are always admin-issued.
ALTER TABLE invites ADD COLUMN group_manager INTEGER NOT NULL DEFAULT 0
  CHECK (group_manager IN (0, 1) AND (group_manager = 0 OR role <> 'admin'));
ALTER TABLE ui_flashes ADD COLUMN group_id TEXT;

CREATE TABLE invite_groups (
  invite_hash TEXT NOT NULL REFERENCES invites(token_hash) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  PRIMARY KEY (invite_hash, group_id)
);
CREATE INDEX invite_groups_group ON invite_groups(group_id, invite_hash);
CREATE INDEX group_invites_creator ON invites(created_by) WHERE group_manager = 1 AND used_at IS NULL;

-- Derived changes use system attribution. This also covers writes by the previous Worker.
CREATE TRIGGER clean_member_groups AFTER UPDATE OF status, affiliation ON members
WHEN (NEW.status <> 'active' AND OLD.status = 'active') OR NEW.affiliation <> OLD.affiliation
BEGIN
  INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT lower(hex(randomblob(16))), unixepoch('subsec') * 1000, NULL, 'invite.revoke',
    json_object('id', token_hash)
  FROM invites WHERE group_manager = 1 AND used_at IS NULL AND created_by = NEW.id
    AND EXISTS (SELECT 1 FROM invite_groups target
      JOIN group_managers gm ON gm.group_id = target.group_id AND gm.member_id = NEW.id
      JOIN groups g ON g.id = gm.group_id
      WHERE target.invite_hash = invites.token_hash
        AND (NEW.status <> 'active' OR (g.affiliation = 'internal' AND NEW.affiliation = 'external')));
  DELETE FROM invites WHERE group_manager = 1 AND used_at IS NULL AND created_by = NEW.id
    AND EXISTS (SELECT 1 FROM invite_groups target
      JOIN group_managers gm ON gm.group_id = target.group_id AND gm.member_id = NEW.id
      JOIN groups g ON g.id = gm.group_id
      WHERE target.invite_hash = invites.token_hash
        AND (NEW.status <> 'active' OR (g.affiliation = 'internal' AND NEW.affiliation = 'external')));

  INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT lower(hex(randomblob(16))), unixepoch('subsec') * 1000, NULL, 'group.manager.remove',
    json_object('id', g.id, 'slug', g.slug, 'memberId', NEW.id)
  FROM group_managers gm JOIN groups g ON g.id = gm.group_id WHERE gm.member_id = NEW.id
    AND (NEW.status <> 'active' OR (g.affiliation = 'internal' AND NEW.affiliation = 'external'));
  DELETE FROM group_managers WHERE member_id = NEW.id
    AND (NEW.status <> 'active' OR (NEW.affiliation = 'external'
      AND group_id IN (SELECT id FROM groups WHERE affiliation = 'internal')));

  INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT lower(hex(randomblob(16))), unixepoch('subsec') * 1000, NULL, 'group.member.remove',
    json_object('id', g.id, 'slug', g.slug, 'memberId', NEW.id)
  FROM group_members gm JOIN groups g ON g.id = gm.group_id WHERE gm.member_id = NEW.id
    AND (NEW.status <> 'active' OR g.affiliation <> NEW.affiliation);
  DELETE FROM group_members WHERE member_id = NEW.id
    AND (NEW.status <> 'active' OR group_id IN (SELECT id FROM groups WHERE affiliation <> NEW.affiliation));
END;
