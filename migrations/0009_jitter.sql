-- Per-job schedule jitter (whole seconds, 0 disables). Scheduled runs are
-- delayed by a random offset in [0, jitter_seconds] (manual runs are never
-- delayed). Local jobs apply it in `quartu run --trigger scheduled`; HTTP/cloud
-- jobs apply a deterministic per-occurrence offset in the quartu-cron Worker.
ALTER TABLE jobs ADD COLUMN jitter_seconds INTEGER NOT NULL DEFAULT 0;
