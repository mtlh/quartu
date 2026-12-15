import { demoJobs, demoMachines, demoRuns } from '#lib/demo';
import type { Job, JobStatus, Machine, Run, TokenInfo } from '#lib/types';
import { hashToken } from './auth';

export type Db = D1Database | undefined;

export { getDb } from './platform';

interface JobRow {
	id: string;
	name: string;
	target: string;
	machine_id: string | null;
	machine_name: string | null;
	source: string;
	native_id: string | null;
	cron_expr: string | null;
	timezone: string;
	command: string;
	command_fingerprint: string | null;
	url: string | null;
	cwd: string | null;
	native_schedule: string | null;
	enabled: number;
	tags: string;
	last_run_at: string | null;
	next_run_at: string | null;
	last_status: string | null;
	created_at: string;
	updated_at: string;
}

function rowToJob(r: JobRow): Job {
	let tags: string[] = [];
	try {
		const parsed: unknown = JSON.parse(r.tags);
		if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string');
	} catch {
		tags = [];
	}
	return {
		id: r.id,
		name: r.name,
		target: (r.target as Job['target']) ?? 'local',
		machineId: r.machine_id,
		machineName: r.machine_name,
		source: r.source,
		nativeId: r.native_id,
		cronExpr: r.cron_expr,
		timezone: r.timezone,
		command: r.command,
		commandFingerprint: r.command_fingerprint ?? null,
		url: r.url,
		cwd: r.cwd,
		nativeSchedule: r.native_schedule,
		enabled: r.enabled === 1,
		tags,
		lastRunAt: r.last_run_at,
		nextRunAt: r.next_run_at,
		lastStatus: (r.last_status as JobStatus) ?? null,
		createdAt: r.created_at,
		updatedAt: r.updated_at
	};
}

const JOB_SELECT = `SELECT j.*, m.name AS machine_name FROM jobs j
  LEFT JOIN machines m ON m.id = j.machine_id`;

export interface DashboardData {
	mode: 'live' | 'demo';
	jobs: Job[];
	runs: Run[];
	machines: Machine[];
}

function online(lastSeenAt: string | null): boolean {
	if (!lastSeenAt) return false;
	return Date.now() - new Date(lastSeenAt).getTime() < 15 * 60_000;
}

export async function loadDashboard(
	db: Db,
	target?: string,
	jobId?: string
): Promise<DashboardData> {
	if (!db) return demoData(target, jobId);
	try {
		const targetValues =
			target === 'cloud' ? ['cloud', 'http'] : target === 'local' ? ['local'] : null;
		// Jobs/runs/machines are independent reads — run them concurrently
		// instead of three serial round trips per page load.
		const jobsPromise = targetValues
			? db
					.prepare(
						`${JOB_SELECT} WHERE j.target IN (${targetValues.map(() => '?').join(',')}) ORDER BY j.enabled DESC, j.name`
					)
					.bind(...targetValues)
					.all<JobRow>()
			: db.prepare(`${JOB_SELECT} ORDER BY j.enabled DESC, j.name`).all<JobRow>();
		const runsPromise = db
			.prepare(
				`SELECT r.*, j.name AS job_name FROM runs r JOIN jobs j ON j.id = r.job_id
				 ${jobId ? 'WHERE r.job_id = ?' : ''} ORDER BY r.started_at DESC LIMIT 50`
			)
			.bind(...(jobId ? [jobId] : []))
			.all<Record<string, unknown>>();
		const machinesPromise = db
			.prepare('SELECT * FROM machines ORDER BY name')
			.all<Record<string, unknown>>();
		const [jobsRes, runsRes, machRes] = await Promise.all([
			jobsPromise,
			runsPromise,
			machinesPromise
		]);
		const jobs = (jobsRes.results ?? []).map(rowToJob);
		// Empty live DB is a valid state (fresh install / wiped): show it empty.
		// Demo data is only for "no DB bound" or (logged) DB errors above.
		const runs: Run[] = (runsRes.results ?? []).map((r) => ({
			id: String(r['id']),
			jobId: String(r['job_id']),
			jobName: String(r['job_name'] ?? ''),
			startedAt: String(r['started_at']),
			finishedAt: (r['finished_at'] as string | null) ?? null,
			exitCode: (r['exit_code'] as number | null) ?? null,
			trigger: String(r['trigger'] ?? 'scheduled'),
			stdout: String(r['stdout_truncated'] ?? ''),
			stderr: String(r['stderr_truncated'] ?? '')
		}));
		const machines: Machine[] = (machRes.results ?? []).map((m) => {
			const lastSeenAt = (m['last_seen_at'] as string | null) ?? null;
			return {
				id: String(m['id']),
				name: String(m['name']),
				os: String(m['os'] ?? ''),
				cliVersion: String(m['cli_version'] ?? ''),
				lastSeenAt,
				createdAt: String(m['created_at'] ?? ''),
				online: online(lastSeenAt)
			};
		});
		return { mode: 'live', jobs, runs, machines };
	} catch (err) {
		console.error('loadDashboard failed, falling back to demo data:', err);
		return demoData(target, jobId);
	}
}

function demoData(target?: string, jobId?: string): DashboardData {
	const jobs = demoJobs.filter((j) =>
		target === 'cloud' ? j.target !== 'local' : target === 'local' ? j.target === 'local' : true
	);
	return {
		mode: 'demo',
		jobs,
		runs: jobId ? demoRuns.filter((r) => r.jobId === jobId) : demoRuns,
		machines: demoMachines
	};
}

export async function setJobEnabled(db: Db, id: string, enabled: boolean): Promise<void> {
	if (!db || id.startsWith('demo-')) return;
	await db
		.prepare('UPDATE jobs SET enabled = ?, updated_at = ? WHERE id = ?')
		.bind(enabled ? 1 : 0, new Date().toISOString(), id)
		.run();
}

/* ---------- machines & tokens ---------- */

export async function verifyToken(
	db: Db,
	token: string
): Promise<{ machineId: string | null; tokenId: string } | null> {
	if (!db) return null;
	const row = await db
		.prepare('SELECT id, machine_id FROM api_tokens WHERE token_hash = ?')
		.bind(hashToken(token))
		.first<{ id: string; machine_id: string | null }>();
	if (!row) return null;
	await db
		.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?')
		.bind(new Date().toISOString(), row.id)
		.run();
	return { machineId: row.machine_id, tokenId: row.id };
}

export async function listTokens(db: Db): Promise<TokenInfo[]> {
	if (!db) return [];
	try {
		const res = await db
			.prepare(
				'SELECT id, label, machine_id, created_at, last_used_at FROM api_tokens ORDER BY created_at DESC'
			)
			.all<Record<string, unknown>>();
		return (res.results ?? []).map((r) => ({
			id: String(r['id']),
			label: String(r['label'] ?? ''),
			machineId: (r['machine_id'] as string | null) ?? null,
			createdAt: String(r['created_at'] ?? ''),
			lastUsedAt: (r['last_used_at'] as string | null) ?? null
		}));
	} catch (err) {
		console.error('listTokens failed:', err);
		return [];
	}
}

export async function createToken(
	db: D1Database,
	label: string,
	machineId: string | null
): Promise<string> {
	const { newToken } = await import('./auth');
	const token = newToken();
	const now = new Date().toISOString();
	await db
		.prepare(
			'INSERT INTO api_tokens (id, machine_id, label, token_hash, created_at) VALUES (?, ?, ?, ?, ?)'
		)
		.bind(crypto.randomUUID(), machineId, label, hashToken(token), now)
		.run();
	return token;
}

export async function upsertMachine(
	db: D1Database,
	name: string,
	os: string,
	cliVersion: string
): Promise<string> {
	const now = new Date().toISOString();
	const existing = await db
		.prepare('SELECT id FROM machines WHERE name = ?')
		.bind(name)
		.first<{ id: string }>();
	if (existing) {
		await db
			.prepare('UPDATE machines SET os = ?, cli_version = ?, last_seen_at = ? WHERE id = ?')
			.bind(os, cliVersion, now, existing.id)
			.run();
		return existing.id;
	}
	const id = crypto.randomUUID();
	await db
		.prepare(
			'INSERT INTO machines (id, name, os, cli_version, last_seen_at, created_at) VALUES (?, ?, ?, ?, ?, ?)'
		)
		.bind(id, name, os, cliVersion, now, now)
		.run();
	return id;
}

export async function machineIdForName(db: D1Database, name: string): Promise<string | null> {
	const row = await db
		.prepare('SELECT id FROM machines WHERE name = ?')
		.bind(name)
		.first<{ id: string }>();
	return row?.id ?? null;
}

/**
 * Token/machine binding enforcement: a bound token may only act for its own
 * machine. Returns null when allowed (binding an unbound token on success),
 * or an error message when the token is bound to a different (or any) machine.
 */
export async function checkAndBindTokenMachine(
	db: D1Database,
	verified: { machineId: string | null; tokenId: string },
	requestedName: string
): Promise<string | null> {
	const existingId = await machineIdForName(db, requestedName);
	if (verified.machineId) {
		return verified.machineId === existingId ? null : 'token is bound to a different machine';
	}
	// Unbound token: may claim the named machine (created by caller via upsert).
	return null;
}

export async function bindTokenToMachine(
	db: D1Database,
	tokenId: string,
	machineId: string
): Promise<void> {
	await db
		.prepare('UPDATE api_tokens SET machine_id = ? WHERE id = ? AND machine_id IS NULL')
		.bind(machineId, tokenId)
		.run();
}

/* ---------- sync ---------- */

export interface SyncJobInput {
	nativeId: string;
	name: string;
	cronExpr: string | null;
	timezone?: string | null;
	/**
	 * @deprecated Legacy plaintext command (pre-metadata-only clients). Never
	 * persisted: hashed in memory to `commandFingerprint` and discarded.
	 */
	command?: string | null;
	/** SHA-256 hex of the local command — the only command data held server-side. */
	commandFingerprint?: string | null;
	enabled: boolean;
	source?: string | null;
	target?: string | null;
	url?: string | null;
	/** Ignored for local syncs (working dirs are local-only metadata). */
	cwd?: string | null;
	nativeSchedule?: string | null;
	nextRunAt?: string | null;
	lastStatus?: string | null;
	tags?: string[] | null;
}

/**
 * Resolve the fingerprint to store. A well-formed client fingerprint wins;
 * a legacy plaintext command is hashed here and never written to the DB;
 * anything else becomes null (never store unvalidated strings as commands).
 */
export function resolveCommandFingerprint(job: SyncJobInput): string | null {
	const fp = job.commandFingerprint?.trim().toLowerCase();
	if (fp && /^[0-9a-f]{64}$/.test(fp)) return fp;
	if (typeof job.command === 'string' && job.command.length > 0) return hashToken(job.command);
	return null;
}

export async function syncJobs(
	db: D1Database,
	machineId: string,
	jobs: SyncJobInput[]
): Promise<Record<string, string>> {
	const now = new Date().toISOString();
	const jobIds: Record<string, string> = {};
	// Duplicate (source, nativeId) entries in one payload previously collapsed
	// via insert-then-update; dedupe last-wins keeps the same final state.
	const deduped = new Map<string, SyncJobInput>();
	for (const job of jobs) deduped.set(`${job.source ?? 'imported'}\0${job.nativeId}`, job);
	const uniqueJobs = [...deduped.values()];
	// Full-snapshot semantics per machine+source: drop imported jobs no longer reported.
	// Always include 'imported': an empty payload (no opt-in tasks left) must
	// still prune that machine's previously synced jobs.
	const sources = [...new Set(['imported', ...uniqueJobs.map((j) => j.source ?? 'imported')])];
	// One pre-select for every affected (source, machine) row, reused both for
	// existence checks and for pruning — instead of 2+ round trips per job.
	const existingRes = await db
		.prepare(
			`SELECT id, source, native_id FROM jobs WHERE machine_id = ? AND source IN (${sources
				.map(() => '?')
				.join(',')}) AND native_id IS NOT NULL`
		)
		.bind(machineId, ...sources)
		.all<{ id: string; source: string; native_id: string }>();
	const existingByKey = new Map<string, string>();
	for (const row of existingRes.results ?? []) {
		existingByKey.set(`${row.source}\0${row.native_id}`, row.id);
	}
	const statements: D1PreparedStatement[] = [];
	for (const job of uniqueJobs) {
		const source = job.source ?? 'imported';
		const existingId = existingByKey.get(`${source}\0${job.nativeId}`);
		const id = existingId ?? crypto.randomUUID();
		const target = job.target === 'cloud' || job.target === 'http' ? job.target : 'local';
		// Metadata-only: plaintext command + cwd are never persisted for local
		// jobs (command column stays '', cwd NULL) — only the fingerprint.
		const fingerprint = resolveCommandFingerprint(job);
		if (existingId) {
			statements.push(
				db
					.prepare(
						`UPDATE jobs SET name=?, target=?, cron_expr=?, timezone=?, command='', command_fingerprint=?, url=?, cwd=NULL,
						 native_schedule=?, enabled=?, tags=?, next_run_at=?, last_status=?, updated_at=? WHERE id=?`
					)
					.bind(
						job.name,
						target,
						job.cronExpr,
						job.timezone ?? 'UTC',
						fingerprint,
						job.url ?? null,
						job.nativeSchedule ?? null,
						job.enabled ? 1 : 0,
						JSON.stringify(job.tags ?? []),
						job.nextRunAt ?? null,
						job.lastStatus ?? null,
						now,
						id
					)
			);
		} else {
			statements.push(
				db
					.prepare(
						`INSERT INTO jobs (id, name, target, machine_id, source, native_id, cron_expr, timezone,
						 command, command_fingerprint, url, cwd, native_schedule, enabled, tags, next_run_at, last_status, created_at, updated_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`
					)
					.bind(
						id,
						job.name,
						target,
						machineId,
						source,
						job.nativeId,
						job.cronExpr,
						job.timezone ?? 'UTC',
						fingerprint,
						job.url ?? null,
						job.nativeSchedule ?? null,
						job.enabled ? 1 : 0,
						JSON.stringify(job.tags ?? []),
						job.nextRunAt ?? null,
						job.lastStatus ?? null,
						now,
						now
					)
			);
		}
		jobIds[job.nativeId] = id;
	}
	const keepBySource = new Map<string, Set<string>>();
	for (const job of uniqueJobs) {
		const source = job.source ?? 'imported';
		if (!keepBySource.has(source)) keepBySource.set(source, new Set());
		keepBySource.get(source)!.add(job.nativeId);
	}
	for (const row of existingRes.results ?? []) {
		if (!keepBySource.get(row.source)?.has(row.native_id)) {
			statements.push(db.prepare('DELETE FROM runs WHERE job_id = ?').bind(row.id));
			statements.push(db.prepare('DELETE FROM jobs WHERE id = ?').bind(row.id));
		}
	}
	if (statements.length > 0) await db.batch(statements);
	return jobIds;
}

/**
 * Upsert Cloudflare-imported jobs (machine_id NULL, source 'cloudflare').
 * The unique index on (source, machine_id, native_id) does not cover NULL
 * machine_id rows in SQLite, so existence is checked explicitly.
 * Full-snapshot semantics: previously imported cloud jobs not in this
 * payload are removed.
 */
export async function syncCloudJobs(db: D1Database, jobs: SyncJobInput[]): Promise<number> {
	const now = new Date().toISOString();
	// Same dedupe/batch treatment as syncJobs: last duplicate wins.
	const uniqueJobs = [...new Map(jobs.map((j) => [j.nativeId, j] as const)).values()];
	// One pre-select reused for existence checks and pruning.
	const res = await db
		.prepare(
			"SELECT id, native_id FROM jobs WHERE source = 'cloudflare' AND machine_id IS NULL AND native_id IS NOT NULL"
		)
		.all<{ id: string; native_id: string }>();
	const existingByNativeId = new Map<string, string>();
	for (const row of res.results ?? []) existingByNativeId.set(row.native_id, row.id);
	const statements: D1PreparedStatement[] = [];
	for (const job of uniqueJobs) {
		const existingId = existingByNativeId.get(job.nativeId);
		if (existingId) {
			statements.push(
				db
					.prepare(
						`UPDATE jobs SET name = ?, target = 'cloud', cron_expr = ?, timezone = ?, command = ?,
						 enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?`
					)
					.bind(
						job.name,
						job.cronExpr,
						job.timezone ?? 'UTC',
						'',
						job.enabled ? 1 : 0,
						job.nextRunAt ?? null,
						now,
						existingId
					)
			);
		} else {
			statements.push(
				db
					.prepare(
						`INSERT INTO jobs (id, name, target, machine_id, source, native_id, cron_expr, timezone,
						 command, url, cwd, native_schedule, enabled, tags, next_run_at, last_status, created_at, updated_at)
						 VALUES (?, ?, 'cloud', NULL, 'cloudflare', ?, ?, ?, ?, NULL, NULL, NULL, ?, '[]', ?, NULL, ?, ?)`
					)
					.bind(
						crypto.randomUUID(),
						job.name,
						job.nativeId,
						job.cronExpr,
						job.timezone ?? 'UTC',
						'',
						job.enabled ? 1 : 0,
						job.nextRunAt ?? null,
						now,
						now
					)
			);
		}
	}
	const keep = new Set(uniqueJobs.map((j) => j.nativeId));
	for (const row of res.results ?? []) {
		if (!keep.has(row.native_id)) {
			statements.push(db.prepare('DELETE FROM runs WHERE job_id = ?').bind(row.id));
			statements.push(db.prepare('DELETE FROM jobs WHERE id = ?').bind(row.id));
		}
	}
	if (statements.length > 0) await db.batch(statements);
	return jobs.length;
}

export async function recordRun(
	db: D1Database,
	input: {
		nativeId: string;
		machineId: string | null;
		exitCode: number;
		/** Accepted for caller compatibility, deliberately never persisted. */
		stdout?: string;
		stderr?: string;
		startedAt: string;
		finishedAt: string;
		trigger: string;
	}
): Promise<string | null> {
	// Machine-scoped only: an unbound token must not forge runs for any machine.
	if (!input.machineId) return null;
	const job = await db
		.prepare(
			'SELECT id FROM jobs WHERE machine_id = ? AND native_id = ? ORDER BY created_at DESC LIMIT 1'
		)
		.bind(input.machineId, input.nativeId)
		.first<{ id: string }>();
	if (!job) return null;
	const id = crypto.randomUUID();
	const now = new Date().toISOString();
	// Insert + job update are independent writes — one batch, one round trip.
	await db.batch([
		db
			.prepare(
				`INSERT INTO runs (id, job_id, started_at, finished_at, exit_code, trigger, stdout_truncated, stderr_truncated, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.bind(
				id,
				job.id,
				input.startedAt,
				input.finishedAt,
				input.exitCode,
				input.trigger,
				// Local run output never leaves the machine (metadata-only):
				// stored empty even if a client sends it.
				'',
				'',
				now
			),
		db
			.prepare('UPDATE jobs SET last_run_at = ?, last_status = ?, updated_at = ? WHERE id = ?')
			.bind(input.startedAt, input.exitCode === 0 ? 'ok' : 'failed', now, job.id)
	]);
	return id;
}
