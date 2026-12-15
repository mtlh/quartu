-- Quartu initial schema (personal cron control plane)
CREATE TABLE IF NOT EXISTS machines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  os TEXT NOT NULL DEFAULT '',
  cli_version TEXT NOT NULL DEFAULT '',
  last_seen_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_tokens (
  id TEXT PRIMARY KEY,
  machine_id TEXT REFERENCES machines(id) ON DELETE SET NULL,
  label TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_used_at TEXT
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  target TEXT NOT NULL CHECK (target IN ('local', 'cloud', 'http')),
  machine_id TEXT REFERENCES machines(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual',
  native_id TEXT,
  cron_expr TEXT,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  command TEXT NOT NULL DEFAULT '',
  url TEXT,
  cwd TEXT,
  native_schedule TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  tags TEXT NOT NULL DEFAULT '[]',
  last_run_at TEXT,
  next_run_at TEXT,
  last_status TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_native_key
  ON jobs (source, machine_id, native_id) WHERE native_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS jobs_target_idx ON jobs (target);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  exit_code INTEGER,
  trigger TEXT NOT NULL DEFAULT 'scheduled',
  stdout_truncated TEXT NOT NULL DEFAULT '',
  stderr_truncated TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_job_idx ON runs (job_id, started_at DESC);
