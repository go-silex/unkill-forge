ALTER TABLE share_links ADD COLUMN visits INTEGER NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN non_bot_visits INTEGER NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN first_visit_at INTEGER;
ALTER TABLE share_links ADD COLUMN last_visit_at INTEGER;

CREATE TABLE share_link_visits (
  id INTEGER PRIMARY KEY,
  share_link_id TEXT NOT NULL REFERENCES share_links(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  country TEXT,
  referrer_host TEXT,
  bot INTEGER NOT NULL CHECK (bot IN (0, 1)),
  browser TEXT NOT NULL
);
CREATE INDEX share_link_visits_link ON share_link_visits(share_link_id, at);
