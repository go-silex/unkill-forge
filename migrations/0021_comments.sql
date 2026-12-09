CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  artefact_id TEXT NOT NULL REFERENCES artefacts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision > 0),
  author_id TEXT NOT NULL REFERENCES members(id),
  parent_id TEXT,
  scope TEXT NOT NULL CHECK (scope IN ('internal', 'shared')),
  target_json TEXT CHECK (target_json IS NULL OR
    (length(CAST(target_json AS BLOB)) <= 4096 AND
      CASE WHEN json_valid(target_json) THEN json_type(target_json) = 'object' ELSE 0 END)),
  body TEXT,
  status TEXT CHECK (status IN ('open', 'resolved')),
  resolved_by TEXT REFERENCES members(id),
  resolved_at INTEGER,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER,
  deleted_by TEXT REFERENCES members(id),
  UNIQUE (id, artefact_id, scope),
  FOREIGN KEY (parent_id, artefact_id, scope) REFERENCES comments(id, artefact_id, scope) ON DELETE CASCADE,
  CHECK ((deleted_at IS NULL AND deleted_by IS NULL AND body IS NOT NULL
          AND instr(body, char(0)) = 0 AND length(body) BETWEEN 1 AND 5000)
      OR (deleted_at IS NOT NULL AND deleted_by IS NOT NULL AND body IS NULL)),
  CHECK ((parent_id IS NULL AND target_json IS NOT NULL AND status IS NOT NULL
          AND ((status = 'open' AND resolved_by IS NULL AND resolved_at IS NULL)
            OR (status = 'resolved' AND resolved_by IS NOT NULL AND resolved_at IS NOT NULL)))
      OR (parent_id IS NOT NULL AND target_json IS NULL AND status IS NULL
          AND resolved_by IS NULL AND resolved_at IS NULL))
);

CREATE TRIGGER comments_root_parent BEFORE INSERT ON comments
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM comments WHERE id = NEW.parent_id AND artefact_id = NEW.artefact_id
    AND scope = NEW.scope AND parent_id IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'comment parent must be a root of the same artefact and scope');
END;

CREATE TRIGGER comments_identity_immutable BEFORE UPDATE OF id, artefact_id, revision, author_id, parent_id, scope, target_json ON comments
WHEN NEW.id IS NOT OLD.id OR NEW.artefact_id IS NOT OLD.artefact_id OR NEW.revision IS NOT OLD.revision
  OR NEW.author_id IS NOT OLD.author_id OR NEW.parent_id IS NOT OLD.parent_id
  OR NEW.scope IS NOT OLD.scope OR NEW.target_json IS NOT OLD.target_json
BEGIN
  SELECT RAISE(ABORT, 'comment identity is immutable');
END;

CREATE INDEX comments_artefact_created ON comments(artefact_id, created_at);
CREATE INDEX comments_parent_created ON comments(parent_id, created_at);
CREATE INDEX comments_author_created ON comments(author_id, created_at);
CREATE INDEX comments_artefact_parent ON comments(artefact_id, parent_id);
CREATE INDEX comments_live_artefact ON comments(artefact_id) WHERE deleted_at IS NULL;
CREATE INDEX audit_comment_create_member_at ON audit_log(member_id, at) WHERE action = 'comment.create';
