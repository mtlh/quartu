import { nextRun } from '#lib/cron';
import { stringifyValue } from '#lib/text';
import { demoJobs, demoMachines, demoRuns } from '#lib/demo';
import {
	HTTP_TIMEOUT_DEFAULT_MS,
	HTTP_TIMEOUT_MAX_MS,
	HTTP_TIMEOUT_MIN_MS,
	parseJobHeaders,
	REDACTED_HTTP_VALUE,
	normalizeStoredExpectedStatus,
	normalizeStoredHttpMethod,
	normalizeStoredJitterSeconds,
	redactedHttpBody,
	validateHttpJob
} from '#lib/http-job';
import type { HttpJobInput } from '#lib/http-job';
import {
	computeRunSeries,
	DAY_MS,
	emptySeriesBuckets,
	normalizeSeriesOptions,
	seriesFromAggregateRows,
	type RunSeries,
	type RunSeriesAggregateRow,
	type RunSeriesOptions
} from '#lib/run-series';
import {
	clampStatsDays,
	computeRunStats,
	emptyRunStats,
	runDurationMs,
	statsFromAggregateRow,
	STATS_WINDOW_DAYS
} from '#lib/run-stats';
import { httpStatusCodeFromRun, normalizeHttpStatusCode } from '#lib/status-code';
import { nextRunAtAfterLast } from '#lib/run-order';
import type {
	AuditActorKind,
	AuditEvent,
	Job,
	JobStatus,
	Machine,
	Run,
	RunStats,
	TokenInfo
} from '#lib/types';

export { computeRunSeries } from '#lib/run-series';
export type { RunSeries, RunSeriesBucket, RunSeriesOptions } from '#lib/run-series';
import { hashToken, shouldTouchTokenLastUsed } from './auth';
import { withSpan } from '#lib/telemetry';

const DELETE_RUNS_SQL = 'DELETE FROM runs WHERE job_id = ?';
const DELETE_JOB_SQL = 'DELETE FROM jobs WHERE id = ?';

export type Db = D1Database | undefined;

/** User-facing error for write actions when D1 is missing or not migrated. */
export const DB_NOT_READY_ERROR =
	'Database not ready — bind D1 and apply the migrations, then try again.';

export { getDb } from './platform';

/**
 * Instrument one D1 helper operation as a child span. Deliberately attaches
 * only the operation name — no SQL text or parameters ever leave the Worker.
 */
async function withDbSpan<T>(operation: string, fn: () => Promise<T>): Promise<T> {
	return withSpan(
		`quartu.db.${operation}`,
		{
			'db.system': 'd1',
			'db.operation': operation,
			'quartu.component': 'db',
			'quartu.operation': operation
		},
		fn
	);
}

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
	headers: string | null;
	timeout_ms: number | null;
	expect_body_prefix: string | null;
	method: string | null;
	body: string | null;
	expected_status: number | null;
	jitter_seconds?: number | null;
	cwd: string | null;
	native_schedule: string | null;
	enabled: number;
	tags: string;
	last_run_at: string | null;
	next_run_at: string | null;
	last_status: string | null;
	/** Absent (undefined) until migration 0007 is applied — normalize handles both. */
	last_status_code?: number | null;
	/** Fallback source when `last_status_code` is NULL (legacy/old-worker runs). */
	latest_run_http_status_code?: number | null;
	latest_run_stdout?: string | null;
	created_at: string;
	updated_at: string;
}

// HTTP-job validation lives in src/lib/http-job.ts (pure, shared with the
// cron Worker + tests); re-exported here so existing db.ts importers keep working.
export {
	HTTP_METHODS,
	HTTP_TIMEOUT_DEFAULT_MS,
	HTTP_TIMEOUT_MAX_MS,
	HTTP_TIMEOUT_MIN_MS,
	JITTER_MAX_SECONDS,
	MAX_HTTP_BODY_BYTES,
	MAX_HTTP_HEADERS,
	normalizeStoredJitterSeconds,
	validateHttpJob,
	validateJitterSeconds
} from '#lib/http-job';
export type { HttpJobInput, HttpMethod, ValidatedHttpJob } from '#lib/http-job';

/**
 * Map a DB row to the API/UI Job shape. Header VALUES and the request BODY
 * are redacted by default (every read path); pass
 * { redactHeaders: false, redactBody: false } only for internal patch-merge
 * use — never return that shape to a client.
 */
function rowToJob(r: JobRow, opts: { redactHeaders?: boolean; redactBody?: boolean } = {}): Job {
	let tags: string[] = [];
	try {
		const parsed: unknown = JSON.parse(r.tags);
		if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string');
	} catch {
		tags = [];
	}
	const rawHeaders = parseJobHeaders(r.headers);
	const headers =
		opts.redactHeaders === false
			? rawHeaders
			: Object.fromEntries(Object.keys(rawHeaders).map((k) => [k, REDACTED_HTTP_VALUE]));
	return {
		id: r.id,
		name: r.name,
		target: (r.target as Job['target'] | null | undefined) ?? 'local',
		machineId: r.machine_id,
		machineName: r.machine_name,
		source: r.source,
		nativeId: r.native_id,
		cronExpr: r.cron_expr,
		timezone: r.timezone,
		command: r.command,
		commandFingerprint: r.command_fingerprint ?? null,
		url: r.url,
		headers,
		timeoutMs:
			typeof r.timeout_ms === 'number' && r.timeout_ms >= HTTP_TIMEOUT_MIN_MS
				? Math.min(r.timeout_ms, HTTP_TIMEOUT_MAX_MS)
				: HTTP_TIMEOUT_DEFAULT_MS,
		expectBodyPrefix: r.expect_body_prefix ?? null,
		method: normalizeStoredHttpMethod(r.method),
		body: opts.redactBody === false ? (r.body ?? null) : redactedHttpBody(r.body),
		bodySet: Boolean(r.body),
		expectedStatus: normalizeStoredExpectedStatus(r.expected_status),
		jitterSeconds: normalizeStoredJitterSeconds(r.jitter_seconds),
		cwd: r.cwd,
		nativeSchedule: r.native_schedule,
		enabled: r.enabled === 1,
		tags,
		lastRunAt: r.last_run_at,
		nextRunAt: nextRunAtAfterLast(r.next_run_at, r.last_run_at),
		lastStatus: (r.last_status as JobStatus) ?? null,
		lastStatusCode:
			normalizeHttpStatusCode(r.last_status_code) ??
			httpStatusCodeFromRun({
				httpStatusCode: r.latest_run_http_status_code,
				stdout: r.latest_run_stdout
			}),
		createdAt: r.created_at,
		updatedAt: r.updated_at
	};
}

const JOB_SELECT = `SELECT j.*, m.name AS machine_name,
    lr.http_status_code AS latest_run_http_status_code,
    CASE WHEN lr.http_status_code IS NULL THEN lr.stdout_truncated END AS latest_run_stdout
  FROM jobs j
  LEFT JOIN machines m ON m.id = j.machine_id
  LEFT JOIN runs lr ON lr.id = (
    SELECT r.id FROM runs r WHERE r.job_id = j.id
    ORDER BY r.started_at DESC, r.id DESC LIMIT 1
  )`;

/* ---------- runs: duration + statistics (pure seams in #lib/run-stats) ---------- */

/** ISO cutoff instant for the trailing `days` window used by the stats queries. */
function cutoffIso(days: number): string {
	return new Date(Date.now() - days * DAY_MS).toISOString();
}

function rowToRun(r: Record<string, unknown>): Run {
	const startedAt = stringifyValue(r['started_at']);
	const finishedAt = (r['finished_at'] as string | null) ?? null;
	return {
		id: stringifyValue(r['id']),
		jobId: stringifyValue(r['job_id']),
		jobName: stringifyValue(r['job_name'] ?? ''),
		startedAt,
		finishedAt,
		exitCode: (r['exit_code'] as number | null) ?? null,
		trigger: stringifyValue(r['trigger'] ?? 'scheduled'),
		stdout: stringifyValue(r['stdout_truncated'] ?? ''),
		stderr: stringifyValue(r['stderr_truncated'] ?? ''),
		durationMs: runDurationMs(startedAt, finishedAt),
		httpStatusCode: httpStatusCodeFromRun({
			httpStatusCode: r['http_status_code'],
			stdout: r['stdout_truncated']
		})
	};
}

// Pure stats shapes (emptyRunStats/computeRunStats/statsFromAggregateRow) live
// in #lib/run-stats; imported above and used by the SQL queries below.

const STATS_AGGREGATE = `
  COUNT(*) AS run_count,
  COALESCE(SUM(CASE WHEN exit_code = 0 THEN 1 ELSE 0 END), 0) AS success_count,
  COALESCE(SUM(CASE WHEN exit_code IS NOT NULL AND exit_code != 0 THEN 1 ELSE 0 END), 0) AS failure_count,
  COALESCE(SUM(CASE WHEN exit_code IS NOT NULL THEN 1 ELSE 0 END), 0) AS exited_count,
  AVG(CASE WHEN finished_at IS NOT NULL THEN (julianday(finished_at) - julianday(started_at)) * ${DAY_MS} END) AS avg_duration_ms,
  MAX(CASE WHEN finished_at IS NOT NULL THEN (julianday(finished_at) - julianday(started_at)) * ${DAY_MS} END) AS max_duration_ms`;

/** Run statistics over the trailing `days` window (default 30), optionally for one job. */
export async function getRunStats(
	db: D1Database,
	opts: { jobId?: string; days?: number } = {}
): Promise<RunStats> {
	return withDbSpan('run_stats', async () => {
		const days = clampStatsDays(opts.days);
		const cutoff = cutoffIso(days);
		const where = opts.jobId ? ' WHERE job_id = ? AND started_at >= ?' : ' WHERE started_at >= ?';
		const binds = opts.jobId ? [opts.jobId, cutoff] : [cutoff];
		const row = await db
			.prepare(`SELECT ${STATS_AGGREGATE} FROM runs${where}`)
			.bind(...binds)
			.first();
		return statsFromAggregateRow(row, days);
	});
}

/** Per-job run statistics over the trailing window, keyed by job id. */
export async function listJobRunStats(
	db: D1Database,
	days: number = STATS_WINDOW_DAYS
): Promise<Record<string, RunStats>> {
	return withDbSpan('job_run_stats', async () => {
		const windowDays = clampStatsDays(days);
		const cutoff = cutoffIso(windowDays);
		const res = await db
			.prepare(`SELECT job_id, ${STATS_AGGREGATE} FROM runs WHERE started_at >= ? GROUP BY job_id`)
			.bind(cutoff)
			.all();
		const out: Record<string, RunStats> = {};
		for (const row of res.results)
			out[stringifyValue(row['job_id'])] = statsFromAggregateRow(row, windowDays);
		return out;
	});
}

/**
 * Time series for graphs: gap-filled hourly/daily buckets over a trailing
 * window (default 30 days daily; hourly capped at 7 days), optionally for one
 * job. Bucketing is done in SQL (strftime over started_at, UTC-aligned to
 * match the pure helpers in run-series.ts); gaps are filled in TS.
 */
export async function getRunSeries(
	db: D1Database,
	opts: { jobId?: string; days?: number; bucket?: RunSeriesOptions['bucket'] } = {}
): Promise<RunSeries> {
	return withDbSpan('run_series', async () => {
		const { days, bucket } = normalizeSeriesOptions(opts);
		const cutoff = cutoffIso(days);
		const bucketExpr =
			bucket === 'hour'
				? "strftime('%Y-%m-%dT%H:00:00.000Z', started_at)"
				: "strftime('%Y-%m-%dT00:00:00.000Z', started_at)";
		const where = opts.jobId ? 'WHERE job_id = ? AND started_at >= ?' : 'WHERE started_at >= ?';
		const binds = opts.jobId ? [opts.jobId, cutoff] : [cutoff];
		const res = await db
			.prepare(
				`SELECT ${bucketExpr} AS bucket, ${STATS_AGGREGATE} FROM runs ${where} GROUP BY bucket ORDER BY bucket ASC`
			)
			.bind(...binds)
			.all();
		const rows: RunSeriesAggregateRow[] = res.results.map((r) => ({
			bucket: stringifyValue(r['bucket'] ?? ''),
			run_count: (r['run_count'] as number | null) ?? null,
			success_count: (r['success_count'] as number | null) ?? null,
			failure_count: (r['failure_count'] as number | null) ?? null,
			exited_count: (r['exited_count'] as number | null) ?? null,
			avg_duration_ms: (r['avg_duration_ms'] as number | null) ?? null,
			max_duration_ms: (r['max_duration_ms'] as number | null) ?? null
		}));
		return seriesFromAggregateRows(rows, { days, bucket });
	});
}

/** An all-zero gap-filled series (fallbacks/demo-empty states). */
export function emptyRunSeries(opts: RunSeriesOptions = {}): RunSeries {
	const { days, bucket, now } = normalizeSeriesOptions(opts);
	return { bucket, windowDays: days, buckets: emptySeriesBuckets(days, bucket, now) };
}

/* ---------- audit trail (secret-free by construction) ---------- */

export interface AuditActor {
	kind: AuditActorKind;
	/** Machine id (or token id when unbound) for machine actors; null otherwise. */
	ref?: string | null;
}

/** Defensive cap for summaries: single line, bounded length. Callers must never pass secrets. */
export function sanitizeAuditSummary(summary: string): string {
	return summary.replace(/\s+/g, ' ').trim().slice(0, 500);
}

/**
 * Append one audit event. Best-effort: an audit failure (e.g. migration 0006
 * not yet applied) is logged and swallowed so it can never break the mutation
 * it records. NEVER pass header values, bodies, commands, output or tokens.
 */
export async function recordAudit(
	db: D1Database,
	actor: AuditActor,
	action: string,
	targetType: string,
	targetId: string | null,
	summary: string
): Promise<void> {
	await withDbSpan('record_audit', async () => {
		try {
			await db
				.prepare(
					'INSERT INTO audit_events (id, actor_kind, actor_ref, action, target_type, target_id, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
				)
				.bind(
					crypto.randomUUID(),
					actor.kind,
					actor.ref ?? null,
					action,
					targetType,
					targetId,
					sanitizeAuditSummary(summary),
					new Date().toISOString()
				)
				.run();
		} catch (err) {
			console.error('recordAudit failed (mutation already applied):', err);
		}
	});
}

/** Most recent audit events, newest first. */
export async function listAuditEvents(db: D1Database, limit = 50): Promise<AuditEvent[]> {
	return withDbSpan('list_audit_events', async () => {
		const capped = Math.min(200, Math.max(1, Math.floor(limit) || 50));
		const res = await db
			.prepare('SELECT * FROM audit_events ORDER BY created_at DESC, id DESC LIMIT ?')
			.bind(capped)
			.all();
		return res.results.map((r) => ({
			id: stringifyValue(r['id']),
			actorKind: ((r['actor_kind'] as string | null | undefined) ?? 'system') as AuditActorKind,
			actorRef: (r['actor_ref'] as string | null) ?? null,
			action: stringifyValue(r['action'] ?? ''),
			targetType: stringifyValue(r['target_type'] ?? ''),
			targetId: (r['target_id'] as string | null) ?? null,
			summary: stringifyValue(r['summary'] ?? ''),
			createdAt: stringifyValue(r['created_at'] ?? '')
		}));
	});
}

export interface DashboardData {
	mode: 'live' | 'demo';
	jobs: Job[];
	runs: Run[];
	machines: Machine[];
	/** Trailing-30-day aggregates (see getRunStats); zeroed in demo when no runs fall in-window. */
	overviewStats: RunStats;
	/**
	 * Gap-filled daily series for the trailing 30 days (global on list pages,
	 * the requested job's on /jobs/[id]). Feeds the run-history graphs.
	 */
	series: RunSeries;
}

function online(lastSeenAt: string | null): boolean {
	if (!lastSeenAt) return false;
	return Date.now() - new Date(lastSeenAt).getTime() < 15 * 60_000;
}

function rowToMachine(m: Record<string, unknown>): Machine {
	const lastSeenAt = (m['last_seen_at'] as string | null) ?? null;
	return {
		id: stringifyValue(m['id']),
		name: stringifyValue(m['name']),
		os: stringifyValue(m['os'] ?? ''),
		cliVersion: stringifyValue(m['cli_version'] ?? ''),
		lastSeenAt,
		createdAt: stringifyValue(m['created_at'] ?? ''),
		online: online(lastSeenAt)
	};
}

export async function loadDashboard(
	db: Db,
	target?: string,
	jobId?: string
): Promise<DashboardData> {
	if (!db) return demoData(target, jobId);
	try {
		const targetValues =
			target === 'cloud' ? ['cloud', 'http'] : target === 'local' ? ['local'] : undefined;
		// Start every child query inside the parent span so the per-operation
		// spans nest under load_dashboard; the reads still run concurrently.
		const [jobs, runs, machines, overviewStats, series] = await withSpan<
			[Job[], Run[], Machine[], RunStats, RunSeries]
		>(
			'quartu.db.load_dashboard',
			{
				'db.system': 'd1',
				'db.operation': 'load_dashboard',
				'quartu.component': 'db',
				'quartu.operation': 'load_dashboard'
			},
			() =>
				Promise.all([
					listJobsRaw(db, targetValues),
					listRuns(db, { jobId, limit: 50 }),
					listMachines(db),
					// Stats are independent reads too; a no-runs DB yields zeroes
					// via the aggregate fallbacks rather than failing the page.
					getRunStats(db).catch(() => emptyRunStats(STATS_WINDOW_DAYS)),
					getRunSeries(db, { jobId }).catch(() => emptyRunSeries())
				])
		);
		// Empty live DB is a valid state (fresh install / wiped): show it empty.
		// Demo data is only for "no DB bound" or (logged) DB errors above.
		return { mode: 'live', jobs, runs, machines, overviewStats, series };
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
		machines: demoMachines,
		overviewStats: computeRunStats(demoRuns),
		series: computeRunSeries(jobId ? demoRuns.filter((r) => r.jobId === jobId) : demoRuns)
	};
}

export interface JobsPageData {
	mode: 'live' | 'demo';
	jobs: Job[];
}

function demoJobsPage(target?: 'local' | 'cloud'): JobsPageData {
	const jobs = demoJobs.filter((j) =>
		target === 'cloud' ? j.target !== 'local' : target === 'local' ? j.target === 'local' : true
	);
	return { mode: 'demo', jobs };
}

/** Lightweight loader for /local and /cloud — jobs only, no runs/stats/series. */
export async function loadJobsPage(db: Db, target?: 'local' | 'cloud'): Promise<JobsPageData> {
	if (!db) return demoJobsPage(target);
	try {
		const targets =
			target === 'cloud' ? ['cloud', 'http'] : target === 'local' ? ['local'] : undefined;
		return { mode: 'live', jobs: await listJobsRaw(db, targets) };
	} catch (err) {
		console.error('loadJobsPage failed, falling back to demo data:', err);
		return demoJobsPage(target);
	}
}

export interface RunsPageData {
	mode: 'live' | 'demo';
	runs: Run[];
}

/** Lightweight loader for /runs — latest run history only. */
export async function loadRunsPage(db: Db): Promise<RunsPageData> {
	if (!db) return { mode: 'demo', runs: demoRuns };
	try {
		return { mode: 'live', runs: await listRuns(db) };
	} catch (err) {
		console.error('loadRunsPage failed, falling back to demo data:', err);
		return { mode: 'demo', runs: demoRuns };
	}
}

export interface JobPageData {
	mode: 'live' | 'demo';
	job: Job | null;
	stats: RunStats | null;
	series: RunSeries;
	runs: Run[];
}

function demoJobPage(id: string): JobPageData {
	const job = demoJobs.find((j) => j.id === id) ?? null;
	const runs = demoRuns.filter((r) => r.jobId === id);
	return {
		mode: 'demo',
		job,
		stats: runs.length > 0 ? computeRunStats(runs) : null,
		series: computeRunSeries(runs),
		runs
	};
}

/** Job detail loader: one job + its runs/stats/series, not the whole registry. */
export async function loadJobPage(db: Db, id: string): Promise<JobPageData> {
	if (!db) return demoJobPage(id);
	try {
		const [job, runs, stats, series] = await Promise.all([
			getJob(db, id),
			listRuns(db, { jobId: id }),
			getRunStats(db, { jobId: id }),
			getRunSeries(db, { jobId: id })
		]);
		return { mode: 'live', job, stats, series, runs };
	} catch (err) {
		console.error('loadJobPage failed, falling back to demo data:', err);
		return demoJobPage(id);
	}
}

/* ---------- registry API (shared by web + CLI) ---------- */

export interface ListJobsOptions {
	/** Restrict to these targets; omit for all jobs. */
	targets?: string[];
	/** Case-insensitive substring match on name/nativeId/source/machine. */
	search?: string;
	enabled?: boolean;
}

export async function listJobs(db: D1Database, opts: ListJobsOptions = {}): Promise<Job[]> {
	const jobs = await listJobsRaw(db, opts.targets);
	return jobs.filter(
		(j) =>
			(opts.enabled === undefined || j.enabled === opts.enabled) && matchesSearch(j, opts.search)
	);
}

function matchesSearch(j: Job, search?: string): boolean {
	if (!search) return true;
	const q = search.toLowerCase();
	return [j.name, j.nativeId ?? '', j.source, j.machineName ?? '', j.url ?? '']
		.join('\n')
		.toLowerCase()
		.includes(q);
}

async function listJobsRaw(db: D1Database, targets?: string[]): Promise<Job[]> {
	return withDbSpan('list_jobs', async () => {
		const res = targets?.length
			? await db
					.prepare(
						`${JOB_SELECT} WHERE j.target IN (${targets.map(() => '?').join(',')}) ORDER BY j.enabled DESC, j.name`
					)
					.bind(...targets)
					.all<JobRow>()
			: await db.prepare(`${JOB_SELECT} ORDER BY j.enabled DESC, j.name`).all<JobRow>();
		return res.results.map((r) => rowToJob(r));
	});
}

export async function getJob(db: D1Database, id: string): Promise<Job | null> {
	return withDbSpan('get_job', async () => {
		const row = await db.prepare(`${JOB_SELECT} WHERE j.id = ?`).bind(id).first<JobRow>();
		return row ? rowToJob(row) : null;
	});
}

export async function listRuns(
	db: D1Database,
	opts: { jobId?: string; limit?: number } = {}
): Promise<Run[]> {
	return withDbSpan('list_runs', async () => {
		const limit = Math.min(200, Math.max(1, Math.floor(opts.limit ?? 50)));
		const res = await db
			.prepare(
				`SELECT r.*, j.name AS job_name FROM runs r JOIN jobs j ON j.id = r.job_id
				 ${opts.jobId ? 'WHERE r.job_id = ?' : ''} ORDER BY r.started_at DESC LIMIT ?`
			)
			.bind(...(opts.jobId ? [opts.jobId, limit] : [limit]))
			.all();
		return res.results.map(rowToRun);
	});
}

export async function listMachines(db: D1Database): Promise<Machine[]> {
	return withDbSpan('list_machines', async () => {
		const machRes = await db.prepare('SELECT * FROM machines ORDER BY name').all();
		return machRes.results.map(rowToMachine);
	});
}

/* ---------- HTTP jobs (web /cloud form + CLI add-http, same code path) ---------- */
// Validation/normalisation (validateHttpJob, HttpJobInput, ValidatedHttpJob)
// lives in src/lib/http-job.ts and is re-exported above.

export interface CreateHttpJobResult {
	job: Job;
	created: boolean;
}

/**
 * Create an HTTP job — or, for scripted setup, UPSERT by name: an existing
 * manual HTTP job with the same name is updated in place (id stable, runs
 * preserved) instead of duplicated. With `ifNotExists`, an existing job is
 * returned untouched. `created` distinguishes the two for callers.
 */
export async function createHttpJob(
	db: D1Database,
	input: HttpJobInput,
	actor: AuditActor = { kind: 'session' }
): Promise<CreateHttpJobResult> {
	return withDbSpan('upsert_http_job', async () => {
		const v = validateHttpJob(input);
		if ('error' in v) throw new Error(v.error);
		const enabled = input.enabled !== false;
		const now = new Date().toISOString();
		const next = enabled ? nextRun(v.cronExpr, v.timezone) : null;
		const headersJson = JSON.stringify(v.headers);

		const existing = await db
			.prepare(
				"SELECT id FROM jobs WHERE target = 'http' AND source = 'manual' AND name = ? ORDER BY created_at ASC LIMIT 1"
			)
			.bind(v.name)
			.first<{ id: string }>();
		if (existing) {
			if (input.ifNotExists) {
				const job = await getJob(db, existing.id);
				if (!job) throw new Error('failed to load HTTP job');
				return { job, created: false };
			}
			await db
				.prepare(
					`UPDATE jobs SET url = ?, cron_expr = ?, timezone = ?, headers = ?, timeout_ms = ?,
					 expect_body_prefix = ?, method = ?, body = ?, expected_status = ?, jitter_seconds = ?,
					 enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?`
				)
				.bind(
					v.url,
					v.cronExpr,
					v.timezone,
					headersJson,
					v.timeoutMs,
					v.expectBodyPrefix,
					v.method,
					v.body,
					v.expectedStatus,
					v.jitterSeconds,
					enabled ? 1 : 0,
					next,
					now,
					existing.id
				)
				.run();
			const job = await getJob(db, existing.id);
			if (!job) throw new Error('failed to load HTTP job');
			await recordAudit(
				db,
				actor,
				'job.upserted',
				'job',
				job.id,
				`HTTP job "${job.name}" ${enabled ? 'enabled' : 'disabled'} (upsert by name)`
			);
			return { job, created: false };
		}

		const id = crypto.randomUUID();
		await db
			.prepare(
				`INSERT INTO jobs (id, name, target, machine_id, source, native_id, cron_expr, timezone,
				 command, url, headers, timeout_ms, expect_body_prefix, method, body, expected_status,
				 jitter_seconds, cwd, native_schedule, enabled, tags, next_run_at, last_status, created_at, updated_at)
				 VALUES (?, ?, 'http', NULL, 'manual', NULL, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, '[]', ?, NULL, ?, ?)`
			)
			.bind(
				id,
				v.name,
				v.cronExpr,
				v.timezone,
				v.url,
				headersJson,
				v.timeoutMs,
				v.expectBodyPrefix,
				v.method,
				v.body,
				v.expectedStatus,
				v.jitterSeconds,
				enabled ? 1 : 0,
				next,
				now,
				now
			)
			.run();
		const job = await getJob(db, id);
		if (!job) throw new Error('failed to create HTTP job');
		await recordAudit(
			db,
			actor,
			'job.created',
			'job',
			job.id,
			`HTTP job "${job.name}" ${enabled ? 'enabled' : 'disabled'}`
		);
		return { job, created: true };
	});
}

export interface PatchJobInput {
	enabled?: boolean;
	name?: string;
	url?: string;
	cronExpr?: string;
	timezone?: string;
	headers?: Record<string, string>;
	timeoutMs?: number;
	timeoutSeconds?: number;
	expectBodyPrefix?: string | null;
	method?: string;
	/** Request body as-is; null clears it. Write-only: responses redact it. */
	body?: string | null;
	expectedStatus?: number | string | null;
	/** Random delay before scheduled fires, in whole seconds (HTTP jobs only). */
	jitterSeconds?: number | string | null;
}

/**
 * Apply a registry patch (the web job-page toggle, plus HTTP-job edits).
 * Editable definition fields (name/url/cron/timezone) are HTTP-only, mirroring
 * the web: local/cloud rows are owned by their sync/import source.
 */
/** Raw job (unredacted headers/body) for internal patch merges — never exposed. */
async function getJobRaw(db: D1Database, id: string): Promise<Job | null> {
	const row = await db.prepare(`${JOB_SELECT} WHERE j.id = ?`).bind(id).first<JobRow>();
	return row ? rowToJob(row, { redactHeaders: false, redactBody: false }) : null;
}

export async function patchJob(
	db: D1Database,
	id: string,
	patch: PatchJobInput,
	actor: AuditActor = { kind: 'session' }
): Promise<Job | { error: string }> {
	return withDbSpan('patch_job', async () => {
		const job = await getJobRaw(db, id);
		if (!job) return { error: 'job not found' };
		const now = new Date().toISOString();
		let { name, url, cronExpr, timezone } = job;
		let headers = job.headers;
		let timeoutMs = job.timeoutMs;
		let expectBodyPrefix = job.expectBodyPrefix;
		let method = job.method;
		let body = job.body;
		let expectedStatus = job.expectedStatus;
		let jitterSeconds = job.jitterSeconds;
		const editsDefinition =
			patch.name !== undefined ||
			patch.url !== undefined ||
			patch.cronExpr !== undefined ||
			patch.timezone !== undefined ||
			patch.headers !== undefined ||
			patch.timeoutMs !== undefined ||
			patch.timeoutSeconds !== undefined ||
			patch.expectBodyPrefix !== undefined ||
			patch.method !== undefined ||
			patch.body !== undefined ||
			patch.expectedStatus !== undefined ||
			patch.jitterSeconds !== undefined;
		if (editsDefinition) {
			if (job.target !== 'http') {
				return {
					error:
						'only HTTP jobs can be edited here — local/cloud definitions are owned by sync/import'
				};
			}
			const v = validateHttpJob({
				name: patch.name ?? job.name,
				url: patch.url ?? job.url ?? '',
				cronExpr: patch.cronExpr ?? job.cronExpr ?? '',
				timezone: patch.timezone ?? job.timezone,
				headers: patch.headers ?? job.headers,
				timeoutMs: patch.timeoutMs ?? job.timeoutMs,
				timeoutSeconds: patch.timeoutSeconds,
				expectBodyPrefix:
					patch.expectBodyPrefix !== undefined ? patch.expectBodyPrefix : job.expectBodyPrefix,
				method: patch.method ?? job.method,
				body: patch.body !== undefined ? patch.body : job.body,
				expectedStatus:
					patch.expectedStatus !== undefined ? patch.expectedStatus : job.expectedStatus,
				jitterSeconds: patch.jitterSeconds !== undefined ? patch.jitterSeconds : job.jitterSeconds
			});
			if ('error' in v) return v;
			({
				name,
				url,
				cronExpr,
				timezone,
				headers,
				timeoutMs,
				expectBodyPrefix,
				method,
				body,
				expectedStatus,
				jitterSeconds
			} = v);
		}
		const enabled = patch.enabled ?? job.enabled;
		await db
			.prepare(
				`UPDATE jobs SET name = ?, url = ?, cron_expr = ?, timezone = ?, headers = ?, timeout_ms = ?,
			 expect_body_prefix = ?, method = ?, body = ?, expected_status = ?, jitter_seconds = ?, enabled = ?,
			 next_run_at = CASE WHEN ? = 1 AND ? IS NOT NULL THEN ? ELSE next_run_at END,
			 updated_at = ? WHERE id = ?`
			)
			.bind(
				name,
				url,
				cronExpr,
				timezone,
				JSON.stringify(headers),
				timeoutMs,
				expectBodyPrefix,
				method,
				body,
				expectedStatus,
				jitterSeconds,
				enabled ? 1 : 0,
				enabled ? 1 : 0,
				cronExpr,
				enabled && cronExpr ? nextRun(cronExpr, timezone) : null,
				now,
				id
			)
			.run();
		const updated = await getJob(db, id);
		if (!updated) return { error: 'job not found' };
		// Audit field NAMES only — never values (headers/url may carry secrets).
		const changedFields = Object.keys(patch).filter(
			(k) => patch[k as keyof PatchJobInput] !== undefined
		);
		if (editsDefinition) {
			await recordAudit(
				db,
				actor,
				'job.patched',
				'job',
				id,
				`Job "${updated.name}" patched fields: ${changedFields.join(', ') || '(none)'}`
			);
		}
		if (patch.enabled !== undefined && patch.enabled !== job.enabled) {
			await recordAudit(
				db,
				actor,
				patch.enabled ? 'job.enabled' : 'job.disabled',
				'job',
				id,
				`Job "${updated.name}" ${patch.enabled ? 'enabled' : 'disabled'}`
			);
		}
		return updated;
	});
}

export async function deleteJob(
	db: D1Database,
	id: string,
	actor: AuditActor = { kind: 'session' }
): Promise<boolean> {
	return withDbSpan('delete_job', async () => {
		const job = await getJob(db, id);
		if (!job) return false;
		await db.prepare(DELETE_RUNS_SQL).bind(id).run();
		await db.prepare(DELETE_JOB_SQL).bind(id).run();
		await recordAudit(
			db,
			actor,
			'job.deleted',
			'job',
			id,
			`Job "${job.name}" (${job.target}/${job.source}) deleted with its runs`
		);
		return true;
	});
}

export async function setJobEnabled(
	db: Db,
	id: string,
	enabled: boolean,
	actor: AuditActor = { kind: 'session' }
): Promise<void> {
	if (!db || id.startsWith('demo-')) return;
	const job = await getJob(db, id);
	if (!job) return;
	const now = new Date().toISOString();
	// Mirror patchJob: re-enabling recomputes next_run_at from the cron
	// expression so the UI never shows a stale/past next run after a toggle.
	const next = enabled && job.cronExpr ? nextRun(job.cronExpr, job.timezone) : null;
	await db
		.prepare(
			`UPDATE jobs SET enabled = ?,
			 next_run_at = CASE WHEN ? = 1 AND ? IS NOT NULL THEN ? ELSE next_run_at END,
			 updated_at = ? WHERE id = ?`
		)
		.bind(enabled ? 1 : 0, enabled ? 1 : 0, job.cronExpr, next, now, id)
		.run();
	if (job.enabled !== enabled) {
		await recordAudit(
			db,
			actor,
			enabled ? 'job.enabled' : 'job.disabled',
			'job',
			id,
			`Job "${job.name}" ${enabled ? 'enabled' : 'disabled'}`
		);
	}
}

/* ---------- machines & tokens ---------- */

export async function verifyToken(
	db: Db,
	token: string
): Promise<{ machineId: string | null; tokenId: string } | null> {
	if (!db) return null;
	return withSpan(
		'quartu.db.verify_token',
		{
			'db.system': 'd1',
			'db.operation': 'verify_token',
			'quartu.component': 'db',
			'quartu.operation': 'verify_token'
		},
		async () => {
			const row = await db
				.prepare('SELECT id, machine_id, last_used_at FROM api_tokens WHERE token_hash = ?')
				.bind(hashToken(token))
				.first<{ id: string; machine_id: string | null; last_used_at: string | null }>();
			if (!row) return null;
			// Throttle the display-only last-used write: a token read should not
			// cost a D1 write on every CLI/API request (traces showed this span
			// dominating 44–75% of typical read requests).
			const now = new Date();
			if (shouldTouchTokenLastUsed(row.last_used_at, now.getTime())) {
				await db
					.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?')
					.bind(now.toISOString(), row.id)
					.run();
			}
			return { machineId: row.machine_id, tokenId: row.id };
		}
	);
}

export async function listTokens(db: Db): Promise<TokenInfo[]> {
	if (!db) return [];
	return withDbSpan('list_tokens', async () => {
		try {
			const res = await db
				.prepare(
					'SELECT id, label, machine_id, created_at, last_used_at FROM api_tokens ORDER BY created_at DESC'
				)
				.all();
			return res.results.map((r) => ({
				id: stringifyValue(r['id']),
				label: stringifyValue(r['label'] ?? ''),
				machineId: (r['machine_id'] as string | null) ?? null,
				createdAt: stringifyValue(r['created_at'] ?? ''),
				lastUsedAt: (r['last_used_at'] as string | null) ?? null
			}));
		} catch (err) {
			console.error('listTokens failed:', err);
			return [];
		}
	});
}

export async function createToken(
	db: D1Database,
	label: string,
	machineId: string | null,
	actor: AuditActor = { kind: 'session' }
): Promise<string> {
	return withDbSpan('create_token', async () => {
		const { newToken } = await import('./auth');
		const token = newToken();
		const now = new Date().toISOString();
		const tokenId = crypto.randomUUID();
		await db
			.prepare(
				'INSERT INTO api_tokens (id, machine_id, label, token_hash, created_at) VALUES (?, ?, ?, ?, ?)'
			)
			.bind(tokenId, machineId, label, hashToken(token), now)
			.run();
		// Label + bound machine only — never the token or its hash.
		await recordAudit(
			db,
			actor,
			'token.created',
			'api_token',
			tokenId,
			`Machine token "${label.slice(0, 80)}" created${machineId ? ' bound to a machine' : ''}`
		);
		return token;
	});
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
	/** Local schedule jitter in whole seconds (0 = none). */
	jitterSeconds?: number | null;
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
	// Defensive type check: this function is also reachable from persisted
	// rows/client JSON and must never throw on a malformed optional field.
	const fp =
		typeof job.commandFingerprint === 'string' ? job.commandFingerprint.trim().toLowerCase() : '';
	if (fp && /^[0-9a-f]{64}$/.test(fp)) return fp;
	// eslint-disable-next-line @typescript-eslint/no-deprecated -- legacy plaintext command is hashed and discarded
	if (typeof job.command === 'string' && job.command.length > 0) return hashToken(job.command);
	return null;
}

export async function syncJobs(
	db: D1Database,
	machineId: string,
	jobs: SyncJobInput[],
	actor: AuditActor = { kind: 'machine', ref: machineId }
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
			`SELECT id, source, native_id, name, target, cron_expr, timezone, command_fingerprint,
			 native_schedule, jitter_seconds, enabled, tags, next_run_at, last_status, last_run_at
			 FROM jobs WHERE machine_id = ? AND source IN (${sources
					.map(() => '?')
					.join(',')}) AND native_id IS NOT NULL`
		)
		.bind(machineId, ...sources)
		.all<{
			id: string;
			source: string;
			native_id: string;
			name: string;
			target: string;
			cron_expr: string | null;
			timezone: string;
			command_fingerprint: string | null;
			native_schedule: string | null;
			jitter_seconds: number | null;
			enabled: number;
			tags: string;
			next_run_at: string | null;
			last_status: string | null;
			last_run_at: string | null;
		}>();
	const existingByKey = new Map<string, string>();
	const existingRowByKey = new Map<string, NonNullable<typeof existingRes.results>[number]>();
	for (const row of existingRes.results) {
		existingByKey.set(`${row.source}\0${row.native_id}`, row.id);
		existingRowByKey.set(`${row.source}\0${row.native_id}`, row);
	}
	let addedCount = 0;
	let changedCount = 0;
	const statements: D1PreparedStatement[] = [];
	for (const job of uniqueJobs) {
		const source = job.source ?? 'imported';
		const existingId = existingByKey.get(`${source}\0${job.nativeId}`);
		const id = existingId ?? crypto.randomUUID();
		const target = job.target === 'cloud' || job.target === 'http' ? job.target : 'local';
		// Metadata-only: plaintext command + cwd are never persisted for local
		// jobs (command column stays '', cwd NULL) — only the fingerprint.
		const fingerprint = resolveCommandFingerprint(job);
		const jitterSeconds = normalizeStoredJitterSeconds(job.jitterSeconds);
		// Change detection for the audit trail only (the UPDATE still runs as
		// before): compare the fields this sync overwrites, so an unchanged
		// snapshot produces no audit row.
		const prior = existingRowByKey.get(`${source}\0${job.nativeId}`);
		// Never let a stale native snapshot overwrite the registry with a next
		// run that is already before/equal to the last recorded run.
		const nextRunAt = nextRunAtAfterLast(job.nextRunAt ?? null, prior?.last_run_at ?? null);
		if (!prior) addedCount++;
		else if (
			prior.name !== job.name ||
			prior.target !== target ||
			prior.cron_expr !== job.cronExpr ||
			prior.timezone !== (job.timezone ?? 'UTC') ||
			prior.command_fingerprint !== fingerprint ||
			prior.native_schedule !== (job.nativeSchedule ?? null) ||
			(prior.jitter_seconds ?? 0) !== jitterSeconds ||
			prior.enabled !== (job.enabled ? 1 : 0) ||
			prior.tags !== JSON.stringify(job.tags ?? []) ||
			prior.next_run_at !== nextRunAt ||
			prior.last_status !== (job.lastStatus ?? null)
		)
			changedCount++;
		if (existingId) {
			statements.push(
				db
					.prepare(
						`UPDATE jobs SET name=?, target=?, cron_expr=?, timezone=?, command='', command_fingerprint=?, url=?, cwd=NULL,
						 native_schedule=?, jitter_seconds=?, enabled=?, tags=?, next_run_at=?, last_status=?, last_status_code=NULL, updated_at=? WHERE id=?`
					)
					.bind(
						job.name,
						target,
						job.cronExpr,
						job.timezone ?? 'UTC',
						fingerprint,
						job.url ?? null,
						job.nativeSchedule ?? null,
						jitterSeconds,
						job.enabled ? 1 : 0,
						JSON.stringify(job.tags ?? []),
						nextRunAt,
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
						 command, command_fingerprint, url, cwd, native_schedule, jitter_seconds, enabled, tags, next_run_at, last_status, created_at, updated_at)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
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
						jitterSeconds,
						job.enabled ? 1 : 0,
						JSON.stringify(job.tags ?? []),
						nextRunAt,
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
		let keep = keepBySource.get(source);
		if (!keep) {
			keep = new Set<string>();
			keepBySource.set(source, keep);
		}
		keep.add(job.nativeId);
	}
	let prunedCount = 0;
	for (const row of existingRes.results) {
		if (!keepBySource.get(row.source)?.has(row.native_id)) {
			prunedCount++;
			statements.push(db.prepare(DELETE_RUNS_SQL).bind(row.id));
			statements.push(db.prepare(DELETE_JOB_SQL).bind(row.id));
		}
	}
	if (statements.length > 0) await db.batch(statements);
	// One aggregate event per sync that changed anything — never per job.
	if (addedCount + changedCount + prunedCount > 0) {
		await recordAudit(
			db,
			actor,
			'sync.completed',
			'machine',
			machineId,
			`Sync applied: ${uniqueJobs.length} reported, ${addedCount} added, ${changedCount} changed, ${prunedCount} pruned`
		);
	}
	return jobIds;
}

/**
 * Upsert Cloudflare-imported jobs (machine_id NULL, source 'cloudflare').
 * The unique index on (source, machine_id, native_id) does not cover NULL
 * machine_id rows in SQLite, so existence is checked explicitly.
 * Full-snapshot semantics: previously imported cloud jobs not in this
 * payload are removed.
 */
export async function syncCloudJobs(
	db: D1Database,
	jobs: SyncJobInput[],
	actor: AuditActor = { kind: 'machine', ref: null }
): Promise<number> {
	const now = new Date().toISOString();
	// Same dedupe/batch treatment as syncJobs: last duplicate wins.
	const uniqueJobs = [...new Map(jobs.map((j) => [j.nativeId, j] as const)).values()];
	// One pre-select reused for existence checks and pruning.
	const res = await db
		.prepare(
			"SELECT id, native_id, name, cron_expr, timezone, enabled, next_run_at FROM jobs WHERE source = 'cloudflare' AND machine_id IS NULL AND native_id IS NOT NULL"
		)
		.all<{
			id: string;
			native_id: string;
			name: string;
			cron_expr: string | null;
			timezone: string;
			enabled: number;
			next_run_at: string | null;
		}>();
	const existingByNativeId = new Map<string, string>();
	const existingRowByNativeId = new Map<string, NonNullable<typeof res.results>[number]>();
	for (const row of res.results) {
		existingByNativeId.set(row.native_id, row.id);
		existingRowByNativeId.set(row.native_id, row);
	}
	let addedCount = 0;
	let changedCount = 0;
	const statements: D1PreparedStatement[] = [];
	for (const job of uniqueJobs) {
		const existingId = existingByNativeId.get(job.nativeId);
		const prior = existingRowByNativeId.get(job.nativeId);
		if (!prior) addedCount++;
		else if (
			prior.name !== job.name ||
			prior.cron_expr !== job.cronExpr ||
			prior.timezone !== (job.timezone ?? 'UTC') ||
			prior.enabled !== (job.enabled ? 1 : 0) ||
			prior.next_run_at !== (job.nextRunAt ?? null)
		)
			changedCount++;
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
	let prunedCount = 0;
	for (const row of res.results) {
		if (!keep.has(row.native_id)) {
			prunedCount++;
			statements.push(db.prepare(DELETE_RUNS_SQL).bind(row.id));
			statements.push(db.prepare(DELETE_JOB_SQL).bind(row.id));
		}
	}
	if (statements.length > 0) await db.batch(statements);
	if (addedCount + changedCount + prunedCount > 0) {
		await recordAudit(
			db,
			actor,
			'cloud_sync.completed',
			'registry',
			null,
			`Cloud sync applied: ${uniqueJobs.length} reported, ${addedCount} added, ${changedCount} changed, ${prunedCount} pruned`
		);
	}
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
	return withSpan(
		'quartu.db.record_run',
		{
			'db.system': 'd1',
			'db.operation': 'record_run',
			'quartu.component': 'db',
			'quartu.operation': 'record_run'
		},
		async () => {
			const job = await db
				.prepare(
					`SELECT id, cron_expr, timezone, enabled, next_run_at
					 FROM jobs WHERE machine_id = ? AND native_id = ? ORDER BY created_at DESC LIMIT 1`
				)
				.bind(input.machineId, input.nativeId)
				.first<{
					id: string;
					cron_expr: string | null;
					timezone: string | null;
					enabled: number;
					next_run_at: string | null;
				}>();
			if (!job) return null;
			const id = crypto.randomUUID();
			const now = new Date().toISOString();
			// Local runs report timing only; advance the next-run preview here
			// (mirroring quartu-cron for HTTP jobs) so a completed cron job never
			// keeps showing the instant that just fired. Non-cron native jobs have
			// no reusable expression: keep a still-future snapshot, else clear it
			// until the next sync refreshes it from the native scheduler.
			const finished = new Date(input.finishedAt);
			const from = Number.isNaN(finished.getTime()) ? new Date(now) : finished;
			let nextRunAt: string | null = null;
			if (job.enabled === 1 && job.cron_expr) {
				nextRunAt = nextRun(job.cron_expr, job.timezone || 'UTC', from);
			} else if (job.next_run_at) {
				nextRunAt = nextRunAtAfterLast(job.next_run_at, input.startedAt);
			}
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
					// Local runs have no HTTP status — clear any stale code from an earlier HTTP run.
					.prepare(
						'UPDATE jobs SET last_run_at = ?, last_status = ?, last_status_code = NULL, next_run_at = ?, updated_at = ? WHERE id = ?'
					)
					.bind(input.startedAt, input.exitCode === 0 ? 'ok' : 'failed', nextRunAt, now, job.id)
			]);
			return id;
		}
	);
}

/* ---------- registry export (versioned, redacted by construction) ---------- */

export const REGISTRY_EXPORT_VERSION = 1;

export interface ExportJob {
	id: string;
	name: string;
	target: Job['target'];
	machineId: string | null;
	machineName: string | null;
	source: string;
	nativeId: string | null;
	cronExpr: string | null;
	timezone: string;
	enabled: boolean;
	tags: string[];
	lastRunAt: string | null;
	nextRunAt: string | null;
	lastStatus: JobStatus;
	/** HTTP status code of the last HTTP run, or null (local jobs / no response yet). */
	lastStatusCode: number | null;
	createdAt: string;
	updatedAt: string;
	/** Local jobs: SHA-256 of the command (the only command data that exists server-side). */
	commandFingerprint: string | null;
	/** HTTP jobs only. */
	url: string | null;
	timeoutMs: number;
	expectBodyPrefix: string | null;
	/** HTTP jobs only: request method (not a secret — exported so import recreates it). */
	method: Job['method'];
	/** HTTP jobs only: exact expected status or null (not a secret). */
	expectedStatus: number | null;
	/** Random delay applied to scheduled fires, whole seconds (0 = none). */
	jitterSeconds: number;
	/**
	 * Whether the job carries a request body. The body itself is a secret and
	 * is NEVER exported (only this "set" indicator) — re-supply it on import.
	 */
	bodySet: boolean;
	/** Header NAMES only — values are secrets and are never exported. */
	headerNames: string[];
}

export interface ExportMachine {
	id: string;
	name: string;
	os: string;
	cliVersion: string;
	lastSeenAt: string | null;
	createdAt: string;
}

export interface RegistryExport {
	version: number;
	exportedAt: string;
	jobs: ExportJob[];
	machines: ExportMachine[];
}

/**
 * Build the owner registry export. Redaction is structural: header values are
 * replaced by their names, request bodies by a `bodySet` indicator, local
 * commands by their fingerprint (the plaintext never reaches D1), and
 * machines carry no token hashes. Re-importing therefore recreates HTTP jobs
 * but never restores header values or bodies — they must be re-supplied.
 */
export async function buildRegistryExport(
	db: D1Database,
	exportedAt: Date = new Date()
): Promise<RegistryExport> {
	const [jobs, machines] = await Promise.all([listJobsRaw(db), listMachines(db)]);
	return {
		version: REGISTRY_EXPORT_VERSION,
		exportedAt: exportedAt.toISOString(),
		jobs: jobs.map((j) => ({
			id: j.id,
			name: j.name,
			target: j.target,
			machineId: j.machineId,
			machineName: j.machineName,
			source: j.source,
			nativeId: j.nativeId,
			cronExpr: j.cronExpr,
			timezone: j.timezone,
			enabled: j.enabled,
			tags: j.tags,
			lastRunAt: j.lastRunAt,
			nextRunAt: j.nextRunAt,
			lastStatus: j.lastStatus,
			lastStatusCode: j.lastStatusCode,
			createdAt: j.createdAt,
			updatedAt: j.updatedAt,
			commandFingerprint: j.commandFingerprint,
			url: j.target === 'http' ? j.url : null,
			timeoutMs: j.timeoutMs,
			expectBodyPrefix: j.expectBodyPrefix,
			method: j.method,
			expectedStatus: j.expectedStatus,
			jitterSeconds: j.jitterSeconds,
			bodySet: j.bodySet,
			headerNames: Object.keys(j.headers)
		})),
		machines: machines.map((m) => ({
			id: m.id,
			name: m.name,
			os: m.os,
			cliVersion: m.cliVersion,
			lastSeenAt: m.lastSeenAt,
			createdAt: m.createdAt
		}))
	};
}
