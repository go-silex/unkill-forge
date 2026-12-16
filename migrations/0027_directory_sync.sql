PRAGMA defer_foreign_keys = ON;

-- Dropping the parent cascades in D1 even with deferred foreign keys.
CREATE TABLE _m0027_group_members AS SELECT * FROM group_members;
CREATE TABLE _m0027_group_managers AS SELECT * FROM group_managers;
CREATE TABLE _m0027_invite_groups AS SELECT * FROM invite_groups;
CREATE TABLE _m0027_artefact_grants AS SELECT * FROM artefact_grants;

-- These triggers reference groups and would make the intermediate schema invalid.
DROP TRIGGER clean_member_groups;
DROP TRIGGER apply_identity_cutover;

CREATE TABLE groups_new (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (length(slug) BETWEEN 1 AND 64
    AND slug NOT GLOB '*[^a-z0-9-]*' AND slug NOT GLOB '-*' AND slug NOT GLOB '*-'),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  affiliation TEXT NOT NULL CHECK (affiliation IN ('internal', 'external')),
  provider TEXT,
  created_by TEXT REFERENCES members(id),
  created_at INTEGER NOT NULL,
  kind TEXT CHECK (kind IS NULL OR (length(kind) BETWEEN 1 AND 32
    AND kind NOT GLOB '*[^a-z0-9-]*' AND kind NOT GLOB '-*' AND kind NOT GLOB '*-')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived'))
);
INSERT INTO groups_new (id, slug, name, affiliation, provider, created_by, created_at)
SELECT id, slug, name, affiliation, provider, created_by, created_at FROM groups;
DROP TABLE groups;
ALTER TABLE groups_new RENAME TO groups;
INSERT INTO group_members SELECT * FROM _m0027_group_members;
INSERT INTO group_managers SELECT * FROM _m0027_group_managers;
INSERT INTO invite_groups SELECT * FROM _m0027_invite_groups;
INSERT INTO artefact_grants SELECT * FROM _m0027_artefact_grants;
DROP TABLE _m0027_group_members;
DROP TABLE _m0027_group_managers;
DROP TABLE _m0027_invite_groups;
DROP TABLE _m0027_artefact_grants;

CREATE TABLE group_bindings (
  group_id TEXT PRIMARY KEY REFERENCES groups(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL CHECK (length(source_id) BETWEEN 1 AND 64),
  external_type TEXT NOT NULL CHECK (length(external_type) BETWEEN 1 AND 32
    AND external_type NOT GLOB '*[^a-z0-9_-]*'),
  external_id TEXT NOT NULL CHECK (length(external_id) BETWEEN 1 AND 256),
  last_synced_at INTEGER NOT NULL,
  UNIQUE (source_id, external_type, external_id)
);
CREATE INDEX group_bindings_source ON group_bindings(source_id, external_type, external_id);
CREATE INDEX groups_kind_status ON groups(status, kind, slug);

CREATE TRIGGER immutable_group_affiliation BEFORE UPDATE OF affiliation ON groups
WHEN NEW.affiliation <> OLD.affiliation
BEGIN
  SELECT RAISE(ABORT, 'Group affiliation is immutable');
END;
CREATE TRIGGER archive_group_members AFTER UPDATE OF status ON groups
WHEN NEW.status = 'archived' AND OLD.status <> 'archived'
BEGIN
  INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT lower(hex(randomblob(16))), unixepoch('subsec') * 1000, NULL, 'group.member.remove',
    json_object('id', NEW.id, 'slug', NEW.slug, 'memberId', member_id)
  FROM group_members WHERE group_id = NEW.id;
  DELETE FROM group_members WHERE group_id = NEW.id;
END;
CREATE TRIGGER binding_source_insert BEFORE INSERT ON group_bindings
WHEN NOT EXISTS (SELECT 1 FROM groups WHERE id = NEW.group_id AND provider = NEW.source_id)
BEGIN
  SELECT RAISE(ABORT, 'Group binding source must match provider');
END;
CREATE TRIGGER binding_source_update BEFORE UPDATE ON group_bindings
WHEN NOT EXISTS (SELECT 1 FROM groups WHERE id = NEW.group_id AND provider = NEW.source_id)
BEGIN
  SELECT RAISE(ABORT, 'Group binding source must match provider');
END;
CREATE TRIGGER bound_group_provider_update BEFORE UPDATE OF provider ON groups
WHEN EXISTS (SELECT 1 FROM group_bindings WHERE group_id = OLD.id AND source_id IS NOT NEW.provider)
BEGIN
  SELECT RAISE(ABORT, 'Group provider must match binding source');
END;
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
CREATE TRIGGER apply_identity_cutover AFTER INSERT ON identity_cutovers
BEGIN
  SELECT RAISE(ABORT, 'Identity cutover requires the active human member and current source identity')
  WHERE NOT EXISTS (
    SELECT 1 FROM identities i JOIN members m ON m.id = i.member_id
    WHERE i.provider = NEW.source_provider AND i.subject = NEW.source_subject
      AND m.id = NEW.member_id AND m.kind = 'human' AND m.status = 'active'
  );
  SELECT RAISE(ABORT, 'Identity cutover destination is already bound or retired')
  WHERE EXISTS (SELECT 1 FROM identities WHERE provider = NEW.target_provider AND subject = NEW.target_subject)
     OR EXISTS (SELECT 1 FROM identity_cutovers
       WHERE source_provider = NEW.target_provider AND source_subject = NEW.target_subject);

  -- A new generation also fences pending login flows, OAuth grants and outstanding uploads.
  UPDATE members SET generation = (SELECT MAX(generation) + 1 FROM members) WHERE id = NEW.member_id;
  -- Sessions reference the current identity; dependent consent and handoff records cascade.
  DELETE FROM sessions WHERE member_id = NEW.member_id;
  UPDATE api_tokens SET revoked_at = NEW.cutover_at WHERE member_id = NEW.member_id AND revoked_at IS NULL;

  INSERT INTO audit_log (id, at, member_id, action, detail_json)
  VALUES (lower(hex(randomblob(16))), NEW.cutover_at, NEW.member_id, 'identity.link', json_object(
    'sourceProvider', NEW.source_provider, 'sourceSubject', NEW.source_subject,
    'targetProvider', NEW.target_provider, 'targetSubject', NEW.target_subject, 'approvalRef', NEW.approval_ref,
    'removedGroupIds', (SELECT json_group_array(g.id ORDER BY g.id) FROM group_members gm
      JOIN groups g ON g.id = gm.group_id WHERE gm.member_id = NEW.member_id AND g.provider = NEW.source_provider)
  ));
  DELETE FROM group_members WHERE member_id = NEW.member_id AND group_id IN (
    SELECT id FROM groups WHERE provider = NEW.source_provider
  );

  UPDATE identities SET provider = NEW.target_provider, subject = NEW.target_subject,
    email = NULL, email_verified = 0, last_login_at = 0
  WHERE provider = NEW.source_provider AND subject = NEW.source_subject;
END;

