-- Metadata-only local sync: local job commands, working dirs and run output
-- must never be stored in the cloud. Prior rows may already hold plaintext
-- commands/output from earlier clients, so scrub them on migration; the next
-- `quartu sync` repopulates command_fingerprint (SHA-256 of the command).
ALTER TABLE jobs ADD COLUMN command_fingerprint TEXT;

UPDATE jobs SET command = '', cwd = NULL WHERE target = 'local';

UPDATE runs SET stdout_truncated = '', stderr_truncated = ''
WHERE job_id IN (SELECT id FROM jobs WHERE target = 'local');
