CREATE TABLE short_links (
  id TEXT PRIMARY KEY NOT NULL,
  -- BINARY collation: codes are case-sensitive and compared byte for byte.
  code TEXT NOT NULL UNIQUE,
  target_url TEXT,
  share_link_id TEXT REFERENCES share_links(id) ON DELETE SET NULL,
  created_by TEXT NOT NULL REFERENCES members(id),
  created_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL REFERENCES members(id),
  updated_at INTEGER NOT NULL,
  visits INTEGER NOT NULL DEFAULT 0,
  non_bot_visits INTEGER NOT NULL DEFAULT 0,
  CHECK (target_url IS NULL OR share_link_id IS NULL)
);
CREATE INDEX short_links_share ON short_links(share_link_id);

CREATE TABLE short_link_visits (
  id INTEGER PRIMARY KEY,
  short_link_id TEXT NOT NULL REFERENCES short_links(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  country TEXT,
  referrer_host TEXT,
  bot INTEGER NOT NULL CHECK (bot IN (0, 1)),
  browser TEXT NOT NULL
);
CREATE INDEX short_link_visits_at ON short_link_visits(at);
CREATE INDEX short_link_visits_link ON short_link_visits(short_link_id, at);
