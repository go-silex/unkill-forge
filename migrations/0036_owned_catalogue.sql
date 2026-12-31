-- "My documents" seeks one owner's documents in display order, so a page costs the same whatever they own.
CREATE INDEX artefacts_owner_recent ON artefacts(owner_id, updated_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE INDEX artefacts_owner_title ON artefacts(owner_id, display_title_key, id) WHERE deleted_at IS NULL;
