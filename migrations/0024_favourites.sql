CREATE TABLE artefact_favourites (
  member_id TEXT NOT NULL REFERENCES members(id),
  artefact_id TEXT NOT NULL REFERENCES artefacts(id) ON DELETE CASCADE,
  PRIMARY KEY (member_id, artefact_id)
);
CREATE INDEX artefact_favourites_artefact ON artefact_favourites(artefact_id);
