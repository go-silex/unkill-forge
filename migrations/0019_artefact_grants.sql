CREATE TABLE artefact_grants (
  artefact_id TEXT NOT NULL REFERENCES artefacts(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  access TEXT NOT NULL CHECK (access IN ('reader', 'editor', 'manager')),
  granted_by TEXT NOT NULL REFERENCES members(id),
  granted_at INTEGER NOT NULL,
  PRIMARY KEY (artefact_id, group_id)
);
CREATE INDEX artefact_grants_group ON artefact_grants(group_id, artefact_id);
