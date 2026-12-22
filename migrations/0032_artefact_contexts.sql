-- The context of a document created under contract version 2 (docs/proposals/contextual-authority-v2 §6.1):
-- an opaque reference and the instance that defines it. Standalone and earlier documents, and those the
-- previous Worker inserts, have none.
ALTER TABLE artefacts ADD COLUMN context_instance TEXT
  CHECK (context_instance IS NULL OR length(context_instance) > 0);
ALTER TABLE artefacts ADD COLUMN context_ref TEXT
  CHECK ((context_ref IS NULL) = (context_instance IS NULL)
    AND (context_ref IS NULL OR (length(context_ref) BETWEEN 1 AND 128 AND context_ref NOT GLOB '*[^!-~]*')));

-- Written once, with the document: no later write gives, changes or removes a context.
CREATE TRIGGER artefact_context_immutable BEFORE UPDATE OF context_instance, context_ref ON artefacts
WHEN NEW.context_instance IS NOT OLD.context_instance OR NEW.context_ref IS NOT OLD.context_ref
BEGIN
  SELECT RAISE(ABORT, 'Artefact context is immutable');
END;

-- The context chosen when the upload of a new document was prepared. The issuer already belongs to one instance.
ALTER TABLE uploads ADD COLUMN context_ref TEXT;
