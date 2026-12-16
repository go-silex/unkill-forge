-- Pins survive membership removal and identity cutover. The identity key itself can move.
CREATE TABLE workspace_admin_pins (
  email TEXT PRIMARY KEY NOT NULL COLLATE NOCASE,
  hd TEXT NOT NULL,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL UNIQUE,
  member_id TEXT NOT NULL UNIQUE REFERENCES members(id)
);
