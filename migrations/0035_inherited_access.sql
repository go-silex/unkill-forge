-- Whether people who inherit a rank in the document's context get it on this document (ADR-0004). Delegated
-- mode alone reads it. Every existing document, and any the previous Worker creates, keeps inheriting.
ALTER TABLE artefacts ADD COLUMN inherits_access INTEGER NOT NULL DEFAULT 1 CHECK (inherits_access IN (0, 1));
