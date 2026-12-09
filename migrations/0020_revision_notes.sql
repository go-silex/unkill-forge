CREATE TABLE revision_notes (
  artefact_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  global_md TEXT NOT NULL,
  slides_json TEXT NOT NULL,
  PRIMARY KEY (artefact_id, revision),
  FOREIGN KEY (artefact_id, revision) REFERENCES revisions(artefact_id, number) ON DELETE CASCADE
);
