-- The name an administrator gives a catalogue folder, by its full tag, and the one external group the folder is
-- meant for: a local group, or a reference scoped to the instance of the application. Nothing here gives access.
CREATE TABLE catalogue_folders (
  tag TEXT PRIMARY KEY NOT NULL CHECK (length(tag) BETWEEN 1 AND 32),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  group_id TEXT REFERENCES groups(id) ON DELETE SET NULL,
  delegated_instance TEXT,
  delegated_group TEXT CHECK (length(delegated_group) BETWEEN 1 AND 256),
  CHECK ((delegated_instance IS NULL) = (delegated_group IS NULL)),
  CHECK (group_id IS NULL OR delegated_group IS NULL)
);
CREATE INDEX catalogue_folders_group ON catalogue_folders(group_id) WHERE group_id IS NOT NULL;
