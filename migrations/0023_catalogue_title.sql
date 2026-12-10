-- Materialize the sort key in the index without an extra row write.
-- v2.20.0 rename checks D1's affected-row count; a maintenance trigger would inflate it.
ALTER TABLE artefacts ADD COLUMN display_title_key TEXT GENERATED ALWAYS AS (lower(catalogue_title)) VIRTUAL;

CREATE INDEX artefacts_catalogue_title_seek
ON artefacts(visibility, display_title_key, id)
WHERE deleted_at IS NULL;
