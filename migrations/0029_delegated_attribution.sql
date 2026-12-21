PRAGMA defer_foreign_keys = ON;

-- A delegated attribution reference is a members row of kind 'delegated', keyed by instance, actor
-- kind and subject. It lets artefacts, revisions and grants keep their non-null member references
-- for a confirmed delegated human or service without any local role, status, affiliation, email,
-- identity or credential. Local rows never become references and references never change.

-- These triggers on other tables reference members and would make the intermediate schema invalid.
DROP TRIGGER snapshot_login_flow_generation;
DROP TRIGGER apply_identity_cutover;

-- No reference to members cascades. Dropping it leaves every referencing row pending under the
-- deferred check; inserting the same IDs into the new members table resolves them, whereas renaming
-- a copy does not, so the copy is the source and the new table takes the name directly.
CREATE TABLE _m0029_members AS SELECT * FROM members;
DROP TABLE members;
CREATE TABLE members (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('human', 'bot', 'delegated')),
  name TEXT NOT NULL,
  email TEXT,
  role TEXT CHECK (role IN ('viewer', 'publisher', 'admin')),
  status TEXT CHECK (status IN ('pending', 'active', 'removed')),
  created_at INTEGER NOT NULL,
  created_by TEXT REFERENCES members(id),
  removed_at INTEGER,
  generation INTEGER NOT NULL DEFAULT 0,
  affiliation TEXT DEFAULT 'internal'
    CHECK (affiliation = 'internal' OR (affiliation = 'external' AND kind = 'human' AND role = 'viewer')),
  -- Prefixed so that unqualified identity columns in existing joins stay unambiguous.
  delegated_instance TEXT,
  delegated_kind TEXT CHECK (delegated_kind IN ('human', 'service')),
  delegated_subject TEXT,
  CHECK (CASE WHEN kind = 'delegated'
    THEN role IS NULL AND status IS NULL AND affiliation IS NULL AND email IS NULL AND created_by IS NULL
      AND removed_at IS NULL AND generation = 0 AND coalesce(length(delegated_instance), 0) > 0
      AND delegated_kind IS NOT NULL AND coalesce(length(delegated_subject), 0) > 0
    ELSE role IS NOT NULL AND status IS NOT NULL AND affiliation IS NOT NULL
      AND delegated_instance IS NULL AND delegated_kind IS NULL AND delegated_subject IS NULL END)
);
INSERT INTO members
  (id, kind, name, email, role, status, created_at, created_by, removed_at, generation, affiliation)
SELECT id, kind, name, email, role, status, created_at, created_by, removed_at, generation, affiliation
FROM _m0029_members;
DROP TABLE _m0029_members;
CREATE INDEX members_generation ON members(generation);
CREATE UNIQUE INDEX members_delegated ON members(delegated_instance, delegated_kind, delegated_subject)
WHERE kind = 'delegated';

CREATE TRIGGER delegated_member_immutable BEFORE UPDATE ON members
WHEN OLD.kind = 'delegated' OR NEW.kind = 'delegated'
BEGIN
  SELECT RAISE(ABORT, 'Delegated attribution references are immutable');
END;
CREATE TRIGGER delegated_member_retained BEFORE DELETE ON members
WHEN OLD.kind = 'delegated'
BEGIN
  SELECT RAISE(ABORT, 'Delegated attribution references are retained');
END;

-- Unchanged definitions, recreated with the table.
CREATE TRIGGER snapshot_login_flow_generation AFTER INSERT ON login_flows
BEGIN
  INSERT INTO login_flow_metadata (state_hash, generation)
  VALUES (NEW.state_hash, (SELECT COALESCE(MAX(generation), 0) FROM members));
END;

CREATE TRIGGER revoke_member_credentials AFTER UPDATE OF status ON members
WHEN NEW.status = 'removed' AND OLD.status <> 'removed'
BEGIN
  UPDATE members
  SET generation = (SELECT MAX(generation) + 1 FROM members)
  WHERE id = NEW.id;
  UPDATE sessions SET revoked_at = unixepoch('subsec') * 1000 WHERE member_id = NEW.id AND revoked_at IS NULL;
  UPDATE api_tokens SET revoked_at = unixepoch('subsec') * 1000 WHERE member_id = NEW.id AND revoked_at IS NULL;
END;

CREATE TRIGGER revoke_viewer_tokens AFTER UPDATE OF role, affiliation ON members
WHEN NEW.kind = 'human' AND NEW.role = 'viewer'
  AND (OLD.role <> 'viewer' OR (NEW.affiliation = 'external' AND OLD.affiliation <> 'external'))
BEGIN
  UPDATE api_tokens SET revoked_at = unixepoch('subsec') * 1000
  WHERE member_id = NEW.id AND revoked_at IS NULL;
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

CREATE TRIGGER clean_member_groups AFTER UPDATE OF status, affiliation ON members
WHEN (NEW.status <> 'active' AND OLD.status = 'active') OR NEW.affiliation <> OLD.affiliation
BEGIN
  INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT lower(hex(randomblob(16))), unixepoch('subsec') * 1000, NULL, 'invite.revoke',
    json_patch(json_object('id', token_hash), COALESCE(
      (SELECT json_object('source', provider) FROM directory_member_mutation WHERE member_id = NEW.id), '{}'))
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
    json_patch(json_object('id', g.id, 'slug', g.slug, 'memberId', NEW.id), COALESCE(
      (SELECT json_object('source', provider) FROM directory_member_mutation WHERE member_id = NEW.id), '{}'))
  FROM group_managers gm JOIN groups g ON g.id = gm.group_id WHERE gm.member_id = NEW.id
    AND (NEW.status <> 'active' OR (g.affiliation = 'internal' AND NEW.affiliation = 'external'));
  DELETE FROM group_managers WHERE member_id = NEW.id
    AND (NEW.status <> 'active' OR (NEW.affiliation = 'external'
      AND group_id IN (SELECT id FROM groups WHERE affiliation = 'internal')));

  INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT lower(hex(randomblob(16))), unixepoch('subsec') * 1000, NULL, 'group.member.remove',
    json_patch(json_object('id', g.id, 'slug', g.slug, 'memberId', NEW.id), COALESCE(
      (SELECT json_object('source', provider) FROM directory_member_mutation WHERE member_id = NEW.id), '{}'))
  FROM group_members gm JOIN groups g ON g.id = gm.group_id WHERE gm.member_id = NEW.id
    AND (NEW.status <> 'active' OR g.affiliation <> NEW.affiliation);
  DELETE FROM group_members WHERE member_id = NEW.id
    AND (NEW.status <> 'active' OR group_id IN (SELECT id FROM groups WHERE affiliation <> NEW.affiliation));
END;

