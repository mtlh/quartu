-- HTTP job options: custom request headers (JSON object; values may be
-- secrets — redacted on every API/UI read path, only the cron Worker reads
-- raw values from D1), per-job fetch timeout, and an optional expected
-- response-body prefix that must match for a run to count as success.
ALTER TABLE jobs ADD COLUMN headers TEXT NOT NULL DEFAULT '{}';
ALTER TABLE jobs ADD COLUMN timeout_ms INTEGER NOT NULL DEFAULT 60000;
ALTER TABLE jobs ADD COLUMN expect_body_prefix TEXT;
