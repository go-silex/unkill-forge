-- One-use continuations for the covers a delegated Manage page already decided to show
-- (ADR-0002 §5). A row holds no bearer value and no application fact: the hash of the URL's random
-- token, the hash of the originating session (as `sessions.id_hash`), the operation ID, the exact
-- artefact revision and whether the generated cover existed at decision time. Rows live at most
-- 60 seconds; delivery deletes the row it uses, and expired rows are purged in bounded pages.
CREATE TABLE page_previews (
  token_hash TEXT PRIMARY KEY NOT NULL,
  session_hash TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  artefact_id TEXT NOT NULL REFERENCES artefacts(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision > 0),
  generated INTEGER NOT NULL CHECK (generated IN (0, 1)),
  expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX page_previews_expiry ON page_previews(expires_at);
CREATE INDEX page_previews_artefact ON page_previews(artefact_id);
