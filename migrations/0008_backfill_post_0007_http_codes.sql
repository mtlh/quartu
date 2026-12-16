-- 0007 backfilled only the runs that existed when it ran. Jobs created (and
-- runs recorded) after it while the cron Worker was still the pre-0007 build
-- have the HTTP code only in `HTTP <code> <url>` stdout. Backfill those too so
-- stored runs/jobs match regardless of which side of migration 0007 they
-- landed on. Idempotent: only fills NULL structured columns.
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
WHERE http_status_code IS NULL
  AND stdout_truncated LIKE 'HTTP %'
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
