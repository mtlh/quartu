-- Governance & observability: append-only audit trail of registry mutations.
-- Rows are secret-free by construction (see recordAudit in src/lib/server/db.ts):
-- actor kind/ref, action, target type/id, a short summary, and a timestamp.
-- Header values, request bodies, commands, run output and token material are
-- NEVER written here. (Renumbered from 0005 to 0006 when the parallel
-- HTTP method/body migration claimed 0005 first.)
CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('machine', 'session', 'system')),
  actor_ref TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_events_created_idx ON audit_events (created_at DESC);
CREATE INDEX IF NOT EXISTS audit_events_target_idx ON audit_events (target_type, target_id);
