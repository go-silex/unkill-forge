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
