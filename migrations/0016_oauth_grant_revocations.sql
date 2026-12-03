CREATE TABLE oauth_grant_revocations (
  grant_id TEXT PRIMARY KEY,
  revoked_at INTEGER NOT NULL
);
CREATE INDEX oauth_grant_revocations_revoked ON oauth_grant_revocations(revoked_at);
