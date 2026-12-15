-- Quartu sessions: opaque random IDs, stored only as SHA-256 hashes.
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT '',
  auth_method TEXT NOT NULL DEFAULT 'owner-token',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expires_idx ON sessions (expires_at);
