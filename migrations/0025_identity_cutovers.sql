-- The operator supplies verified provider subjects, never email addresses.
CREATE TABLE identity_cutovers (
  source_provider TEXT NOT NULL,
  source_subject TEXT NOT NULL,
  target_provider TEXT NOT NULL CHECK (target_provider <> '' AND target_provider <> source_provider),
  target_subject TEXT NOT NULL CHECK (target_subject <> ''),
  member_id TEXT NOT NULL REFERENCES members(id),
  approval_ref TEXT NOT NULL CHECK (length(trim(approval_ref)) > 0),
  cutover_at INTEGER NOT NULL DEFAULT (unixepoch('subsec') * 1000),
  PRIMARY KEY (source_provider, source_subject)
);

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

-- A retired subject cannot become a new member even if an older Worker attempts admission.
CREATE TRIGGER refuse_retired_identity BEFORE INSERT ON identities
WHEN EXISTS (SELECT 1 FROM identity_cutovers WHERE source_provider = NEW.provider AND source_subject = NEW.subject)
BEGIN
  SELECT RAISE(ABORT, 'Identity is retired');
END;
