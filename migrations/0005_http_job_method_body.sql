-- HTTP job method/body/expected status: jobs may fire as POST/PUT/PATCH/
-- DELETE/HEAD (not just GET) with an optional text request body (sent as-is;
-- callers set Content-Type via headers) and an optional exact expected
-- response status. Defaults preserve pre-0005 semantics exactly: method GET,
-- no body, no expected status (2xx/3xx = success). The body may be a secret:
-- it is stored in D1 only because the cron Worker must send it, and is
-- redacted ('set' indicator only) on every API/UI/CLI read path, like header
-- values. Apply before deploying the web app / quartu-cron Worker that use
-- these columns.
ALTER TABLE jobs ADD COLUMN method TEXT NOT NULL DEFAULT 'GET';
ALTER TABLE jobs ADD COLUMN body TEXT;
ALTER TABLE jobs ADD COLUMN expected_status INTEGER;
