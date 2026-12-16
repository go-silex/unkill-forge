CREATE TABLE directory_member_mutation (
  member_id TEXT PRIMARY KEY REFERENCES members(id),
  provider TEXT NOT NULL
);

DROP TRIGGER clean_member_groups;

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

DROP TRIGGER archive_group_members;

CREATE TRIGGER archive_group_members AFTER UPDATE OF status ON groups
WHEN NEW.status = 'archived' AND OLD.status <> 'archived'
BEGIN
  INSERT INTO audit_log (id, at, member_id, action, detail_json)
  SELECT lower(hex(randomblob(16))), unixepoch('subsec') * 1000, NULL, 'group.member.remove',
    CASE WHEN EXISTS (SELECT 1 FROM group_bindings WHERE group_id = NEW.id)
      THEN json_object('id', NEW.id, 'slug', NEW.slug, 'memberId', member_id, 'source', NEW.provider)
      ELSE json_object('id', NEW.id, 'slug', NEW.slug, 'memberId', member_id) END
  FROM group_members WHERE group_id = NEW.id;
  DELETE FROM group_members WHERE group_id = NEW.id;
END;
