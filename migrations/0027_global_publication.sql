ALTER TABLE members ADD COLUMN global_publication INTEGER NOT NULL DEFAULT 0
  CHECK (global_publication IN (0, 1) AND (global_publication = 0 OR kind = 'bot'));

CREATE TRIGGER members_clear_global_publication_on_removal
AFTER UPDATE OF status ON members
WHEN NEW.status = 'removed' AND NEW.global_publication = 1
BEGIN
  UPDATE members SET global_publication = 0 WHERE id = NEW.id;
END;
