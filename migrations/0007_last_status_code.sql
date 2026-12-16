-- Last HTTP status code, stored structurally so the UI can colour a job's
-- status by the code its last run actually received (the cron Worker writes
-- both columns; local runs leave them NULL and fall back to last_status).
ALTER TABLE jobs ADD COLUMN last_status_code INTEGER;
ALTER TABLE runs ADD COLUMN http_status_code INTEGER;

-- Backfill from existing HTTP run output, whose first line is `HTTP <code> <url>`.
UPDATE runs
SET http_status_code = CAST(
	substr(
		stdout_truncated,
		6,
		CASE
			WHEN instr(substr(stdout_truncated, 6), ' ') = 0 THEN length(stdout_truncated) - 5
			ELSE instr(substr(stdout_truncated, 6), ' ') - 1
		END
	) AS INTEGER
)
WHERE stdout_truncated LIKE 'HTTP %'
  AND CAST(
	substr(
		stdout_truncated,
		6,
		CASE
			WHEN instr(substr(stdout_truncated, 6), ' ') = 0 THEN length(stdout_truncated) - 5
			ELSE instr(substr(stdout_truncated, 6), ' ') - 1
		END
	) AS INTEGER
  ) BETWEEN 100 AND 599;

-- Each job's last_status_code mirrors its latest run that recorded a code.
UPDATE jobs
SET last_status_code = (
	SELECT r.http_status_code
	FROM runs r
	WHERE r.job_id = jobs.id AND r.http_status_code IS NOT NULL
	ORDER BY r.started_at DESC, r.id DESC
	LIMIT 1
)
WHERE last_status_code IS NULL;
