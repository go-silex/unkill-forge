-- When to replace a stored cover made by an earlier renderer. The default marks every existing cover, and any
-- the previous Worker still stores, as due now. The current renderer clears it with each cover it stores.
ALTER TABLE generated_covers ADD COLUMN replace_at INTEGER DEFAULT 0;

CREATE INDEX generated_covers_outdated
  ON generated_covers(replace_at, artefact_id) WHERE replace_at IS NOT NULL AND jpeg IS NOT NULL;
