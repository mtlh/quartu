import { createHash } from 'node:crypto';
import {
	HTTP_EXPECTED_STATUS_MAX,
	HTTP_EXPECTED_STATUS_MIN,
	HTTP_METHODS,
	validateExpectedStatus,
	validateHttpMethod
} from '../../src/lib/http-job.js';
import { JITTER_MAX_SECONDS, validateJitterSeconds } from '../../src/lib/jitter.js';
import type { HttpMethod } from '../../src/lib/http-job.js';
import { ConfigError, expandEnvVars, machineOsLabel } from './paths.js';
import { CLI_VERSION } from './version.js';

/**
 * SHA-256 fingerprint of a local job command. This is the ONLY thing about
 * the command that ever leaves the machine: the server can detect that the
 * command changed without learning what it is (paths, args, inline secrets).
 */
export function commandFingerprint(command: string): string {
	return createHash('sha256').update(command).digest('hex');
}

/**
 * Parse repeatable --header flags ("Name: value" or "Name=value").
 * Values are ${QUARTU_*} env-expanded locally (same allowlist as config),
 * so scripts can pass `--header "X-Cron-Secret:${QUARTU_CRON_SECRET}"`
 * without the secret landing in shell history. The expanded value is sent
 * to the server over TLS and stored in D1 (the Worker needs it to fire);
 * API/CLI reads always redact it.
 */
export function parseHeaderFlags(
	entries: string[],
	env: Record<string, string | undefined> = process.env
): Record<string, string> {
	const headers: Record<string, string> = {};
	for (const entry of entries) {
		const colon = entry.indexOf(':');
		const eq = entry.indexOf('=');
		const sep = colon >= 0 ? colon : eq;
		if (sep <= 0) {
			throw new ConfigError(`Invalid --header "${entry}" (expected "Name: value")`);
		}
		const name = entry.slice(0, sep).trim();
		const value = expandEnvVars(entry.slice(sep + 1).trim(), env);
		if (!name) throw new ConfigError(`Invalid --header "${entry}" (empty header name)`);
		headers[name] = value;
	}
	return headers;
}

// Method/status validation is canonical in src/lib/http-job.ts (shared with
// the server + cron Worker); the flag parsers below only adapt its results
// to CLI errors. Note the stricter flag contract: an explicitly supplied
// empty flag is an error here, whereas the server treats '' as "unset".
// (Re-exported for main.ts's add-http/show paths.)
export { HTTP_EXPECTED_STATUS_MAX, HTTP_EXPECTED_STATUS_MIN, HTTP_METHODS };
export type { HttpMethod };
export {
	HTTP_TIMEOUT_MAX_MS,
	HTTP_TIMEOUT_MIN_MS,
	JITTER_MAX_SECONDS,
	REDACTED_HTTP_VALUE
} from '../../src/lib/http-job.js';

/** Validate a --method flag (case-insensitive); undefined stays undefined (server default GET). */
export function parseHttpMethodFlag(raw: string | undefined): HttpMethod | undefined {
	if (raw === undefined) return undefined;
	const result = validateHttpMethod(raw);
	if ('error' in result || !raw.trim()) {
		throw new ConfigError(`Invalid --method "${raw}" (expected one of ${HTTP_METHODS.join(', ')})`);
	}
	return result.method;
}

/** Validate a --jitter flag (whole seconds 0..JITTER_MAX_SECONDS); undefined stays undefined. */
export function parseJitterFlag(raw: string | undefined): number | undefined {
	if (raw === undefined) return undefined;
	if (!raw.trim()) {
		throw new ConfigError(
			`Invalid --jitter "${raw}" (expected whole seconds 0–${JITTER_MAX_SECONDS})`
		);
	}
	const result = validateJitterSeconds(raw);
	if ('error' in result) {
		throw new ConfigError(
			`Invalid --jitter "${raw}" (expected whole seconds 0–${JITTER_MAX_SECONDS})`
		);
	}
	return result.jitterSeconds;
}

/** Validate a --expect-status flag; undefined stays undefined (server default: 2xx/3xx rule). */
export function parseExpectStatusFlag(raw: string | undefined): number | undefined {
	if (raw === undefined) return undefined;
	const result = validateExpectedStatus(raw);
	if ('error' in result || result.expectedStatus === null) {
		throw new ConfigError(
			`Invalid --expect-status "${raw}" (expected a status code ${HTTP_EXPECTED_STATUS_MIN}–${HTTP_EXPECTED_STATUS_MAX})`
		);
	}
	return result.expectedStatus;
}

/**
 * Resolve a --body/--data flag: ${QUARTU_*} env references expand locally
 * (same allowlist as --header values); the expanded text is sent to the
 * server over TLS and stored in D1 — reads always redact it.
 */
export function parseHttpBodyFlag(
	raw: string | undefined,
	env: Record<string, string | undefined> = process.env
): string | undefined {
	return raw === undefined ? undefined : expandEnvVars(raw, env);
}

export interface MeResponse {
	ok: boolean;
	machine: { id: string; name: string } | null;
}

export interface HeartbeatRequest {
	name: string;
	os: string;
	cliVersion: string;
}

export interface HeartbeatResponse {
	machineId: string;
}

/**
 * Wire shape for POST /api/v1/sync. Metadata-only by design: there is
 * deliberately no `command` (or `cwd`) field — the plaintext command never
 * leaves the machine, only its SHA-256 fingerprint.
 */
export interface SyncJobInput {
	nativeId: string;
	name: string;
	cronExpr: string | null;
	timezone: string;
	commandFingerprint: string | null;
	enabled: boolean;
	source: 'imported';
	target: 'local';
	nextRunAt: string | null;
	lastStatus: string | null;
	/** Random delay before scheduled fires, whole seconds (0 = none). */
	jitterSeconds?: number;
	/** Verbatim native schedule (e.g. Task Scheduler trigger text); server binds it. */
	nativeSchedule?: string | null;
}

export interface SyncRequest {
	machine: HeartbeatRequest;
	jobs: SyncJobInput[];
}

export interface SyncResponse {
	machineId: string;
	jobIds: Record<string, string>;
	accepted: number;
}

export interface CloudSyncJobInput {
	nativeId: string;
	name: string;
	cronExpr: string;
	timezone?: string;
	target: 'cloud';
	source: 'cloudflare';
	enabled: boolean;
}

export interface CloudSyncRequest {
	jobs: CloudSyncJobInput[];
}

export interface CloudSyncResponse {
	accepted: number;
	jobIds: Record<string, string>;
}

/**
 * Wire shape for POST /api/v1/runs. Deliberately metadata-only: stdout/stderr
 * are captured and shown locally by `quartu run` but never uploaded.
 */
export interface RunReportRequest {
	nativeId: string;
	exitCode: number;
	startedAt: string;
	finishedAt: string;
	trigger: 'manual' | 'scheduled';
}

export interface RunReportResponse {
	runId: string;
}

/* ---------- registry reads / web-cron management (web parity) ---------- */

/** Mirror of the server Job shape (src/lib/types.ts). Local `command` is
 * always '' server-side (fingerprint only); http jobs carry `url`. */
export interface RegistryJob {
	id: string;
	name: string;
	target: 'local' | 'cloud' | 'http';
	machineId: string | null;
	machineName: string | null;
	source: string;
	nativeId: string | null;
	cronExpr: string | null;
	timezone: string;
	command: string;
	commandFingerprint: string | null;
	url: string | null;
	/** Header names → values, ALWAYS redacted server-side ('•••'). */
	headers: Record<string, string>;
	timeoutMs: number;
	expectBodyPrefix: string | null;
	/** HTTP jobs: request method (default GET). */
	method: HttpMethod;
	/** HTTP jobs: request body, ALWAYS redacted server-side ('•••' when set, else null). */
	body: string | null;
	/** HTTP jobs: whether a request body is set (body content itself is never shown). */
	bodySet: boolean;
	/** HTTP jobs: exact expected response status, or null for the 2xx/3xx rule. */
	expectedStatus: number | null;
	/** Random delay in seconds applied to scheduled fires (0 = none). */
	jitterSeconds: number;
	cwd: string | null;
	nativeSchedule: string | null;
	enabled: boolean;
	tags: string[];
	lastRunAt: string | null;
	nextRunAt: string | null;
	lastStatus: string | null;
	/** HTTP status code of the last HTTP run, or null (local jobs / older servers). */
	lastStatusCode?: number | null;
	createdAt: string;
	updatedAt: string;
}

export interface RegistryRun {
	id: string;
	jobId: string;
	jobName: string;
	startedAt: string;
	finishedAt: string | null;
	exitCode: number | null;
	trigger: string;
	stdout: string;
	stderr: string;
	/** finishedAt − startedAt in ms (older servers: absent → undefined). */
	durationMs?: number | null;
	/** HTTP status code the run received (HTTP jobs only; older servers: absent). */
	httpStatusCode?: number | null;
}

/** Mirror of the server RunStats (GET /api/v1/stats). successRate is 0–1. */
export interface RegistryRunStats {
	windowDays: number;
	runCount: number;
	successCount: number;
	failureCount: number;
	successRate: number | null;
	avgDurationMs: number | null;
	maxDurationMs: number | null;
}

/** One hourly/daily bucket of the run time series (mirror of RunSeriesBucket). */
export interface RegistrySeriesBucket {
	bucketStart: string;
	runCount: number;
	successCount: number;
	failureCount: number;
	successRate: number | null;
	avgDurationMs: number | null;
	maxDurationMs: number | null;
}

export interface RegistryRunSeries {
	bucket: 'hour' | 'day';
	windowDays: number;
	buckets: RegistrySeriesBucket[];
}

export interface StatsResponse {
	windowDays: number;
	overview: RegistryRunStats;
	perJob: Record<string, RegistryRunStats>;
	/** Gap-filled series for the graphs (absent on older servers). */
	series?: RegistryRunSeries;
}

/**
 * Render values as a terminal sparkline (unicode blocks, null → '·').
 * Pure helper so `show`/`status` trends are unit-testable.
 */
export function sparkline(
	values: Array<number | null | undefined>,
	opts: { min?: number; max?: number } = {}
): string {
	const blocks = '▁▂▃▄▅▆▇█';
	const present = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
	const min = opts.min ?? (present.length > 0 ? Math.min(...present) : 0);
	const max = opts.max ?? (present.length > 0 ? Math.max(...present) : 1);
	const span = max - min;
	return values
		.map((v) => {
			if (typeof v !== 'number' || !Number.isFinite(v)) return '·';
			if (span <= 0) return blocks[0];
			const idx = Math.min(
				blocks.length - 1,
				Math.max(0, Math.round(((v - min) / span) * (blocks.length - 1)))
			);
			return blocks[idx];
		})
		.join('');
}

/** Versioned registry export document (GET /api/v1/export); header values never present. */
export interface RegistryExport {
	version: number;
	exportedAt: string;
	jobs: Array<Record<string, unknown>>;
	machines: Array<Record<string, unknown>>;
}

export interface RegistryMachine {
	id: string;
	name: string;
	os: string;
	cliVersion: string;
	lastSeenAt: string | null;
	createdAt: string;
	online: boolean;
}

export interface JobDetail {
	job: RegistryJob;
	runs: RegistryRun[];
	/** Trailing-30-day aggregates (absent on older servers). */
	stats?: RegistryRunStats;
	/** Gap-filled daily series for the graphs (absent on older servers). */
	series?: RegistryRunSeries;
	previews: string[];
}

export interface ListJobsParams {
	targets?: Array<'local' | 'cloud' | 'http'>;
	search?: string;
	enabled?: boolean;
}

export interface CreateHttpJobInput {
	name: string;
	url: string;
	cronExpr: string;
	timezone?: string;
	enabled?: boolean;
	headers?: Record<string, string>;
	timeoutMs?: number;
	timeoutSeconds?: number;
	expectBodyPrefix?: string | null;
	method?: string;
	body?: string | null;
	expectedStatus?: number | null;
	/** Random delay before scheduled fires, whole seconds (0 = none). */
	jitterSeconds?: number;
	/** Upsert-by-name is the default; leave an existing job untouched instead. */
	ifNotExists?: boolean;
}

export interface CreateHttpJobResponse {
	job: RegistryJob;
	created: boolean;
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
	body?: string | null;
	expectedStatus?: number | null;
	/** Random delay before scheduled fires, whole seconds (0 = none). */
	jitterSeconds?: number | null;
}

export class QuartuApiError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.name = 'QuartuApiError';
		this.status = status;
	}
}

export interface QuartuClientOptions {
	serverUrl: string;
	token: string;
	timeoutMs?: number;
	fetchFn?: typeof fetch;
}

export class QuartuClient {
	readonly serverUrl: string;
	private readonly token: string;
	private readonly timeoutMs: number;
	private readonly fetchFn: typeof fetch;

	constructor(opts: QuartuClientOptions) {
		this.serverUrl = opts.serverUrl.replace(/\/+$/, '');
		this.token = opts.token;
		this.timeoutMs = opts.timeoutMs ?? 15000;
		this.fetchFn = opts.fetchFn ?? fetch;
	}

	private async request<T>(path: string, init?: RequestInit): Promise<T> {
		const controller = new AbortController();
		const timer = setTimeout(() => {
			controller.abort();
		}, this.timeoutMs);
		let res: Response;
		// Mutating requests must carry a JSON content type even with no body
		// (bodiless DELETE): SvelteKit's CSRF check rejects cross-site
		// form-style submissions, which a missing content type looks like.
		const method = (init?.method ?? 'GET').toUpperCase();
		const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
		try {
			res = await this.fetchFn(`${this.serverUrl}${path}`, {
				...init,
				signal: controller.signal,
				headers: Object.assign(
					{
						Authorization: `Bearer ${this.token}`,
						Accept: 'application/json',
						...(init?.body || mutating ? { 'Content-Type': 'application/json' } : {})
					},
					init?.headers
				)
			});
		} catch (e) {
			if (e instanceof Error && e.name === 'AbortError') {
				throw new QuartuApiError(0, `Request to ${path} timed out after ${this.timeoutMs}ms`);
			}
			throw new QuartuApiError(
				0,
				`Request to ${path} failed: ${e instanceof Error ? e.message : String(e)}`
			);
		} finally {
			clearTimeout(timer);
		}

		const text = await res.text();
		let parsed: unknown = null;
		if (text) {
			try {
				parsed = JSON.parse(text) as unknown;
			} catch {
				parsed = null;
			}
		}
		if (!res.ok) {
			const msg =
				parsed !== null &&
				typeof parsed === 'object' &&
				'error' in (parsed as Record<string, unknown>) &&
				typeof (parsed as Record<string, unknown>).error === 'string'
					? ((parsed as Record<string, unknown>).error as string)
					: text.trim().slice(0, 500) || res.statusText;
			throw new QuartuApiError(res.status, msg);
		}
		return parsed as T;
	}

	me(): Promise<MeResponse> {
		return this.request<MeResponse>('/api/v1/me');
	}

	heartbeat(machine: HeartbeatRequest): Promise<HeartbeatResponse> {
		return this.request<HeartbeatResponse>('/api/v1/machines/heartbeat', {
			method: 'POST',
			body: JSON.stringify(machine)
		});
	}

	sync(payload: SyncRequest): Promise<SyncResponse> {
		return this.request<SyncResponse>('/api/v1/sync', {
			method: 'POST',
			body: JSON.stringify(payload)
		});
	}

	syncCloud(payload: CloudSyncRequest): Promise<CloudSyncResponse> {
		return this.request<CloudSyncResponse>('/api/v1/cloud/sync', {
			method: 'POST',
			body: JSON.stringify(payload)
		});
	}

	postRun(payload: RunReportRequest): Promise<RunReportResponse> {
		return this.request<RunReportResponse>('/api/v1/runs', {
			method: 'POST',
			body: JSON.stringify(payload)
		});
	}

	listJobs(params: ListJobsParams = {}): Promise<{ jobs: RegistryJob[] }> {
		const qs = new URLSearchParams();
		if (params.targets?.length) qs.set('targets', params.targets.join(','));
		if (params.search) qs.set('q', params.search);
		if (params.enabled !== undefined) qs.set('enabled', String(params.enabled));
		const suffix = qs.toString() ? `?${qs.toString()}` : '';
		return this.request<{ jobs: RegistryJob[] }>(`/api/v1/jobs${suffix}`);
	}

	getJob(id: string): Promise<JobDetail> {
		return this.request<JobDetail>(`/api/v1/jobs/${encodeURIComponent(id)}`);
	}

	listRuns(params: { jobId?: string; limit?: number } = {}): Promise<{ runs: RegistryRun[] }> {
		const qs = new URLSearchParams();
		if (params.jobId) qs.set('jobId', params.jobId);
		if (params.limit !== undefined) qs.set('limit', String(params.limit));
		const suffix = qs.toString() ? `?${qs.toString()}` : '';
		return this.request<{ runs: RegistryRun[] }>(`/api/v1/runs${suffix}`);
	}

	listMachines(): Promise<{ machines: RegistryMachine[] }> {
		return this.request<{ machines: RegistryMachine[] }>('/api/v1/machines');
	}

	createHttpJob(input: CreateHttpJobInput): Promise<CreateHttpJobResponse> {
		return this.request<CreateHttpJobResponse>('/api/v1/http/jobs', {
			method: 'POST',
			body: JSON.stringify(input)
		});
	}

	patchJob(id: string, patch: PatchJobInput): Promise<{ job: RegistryJob }> {
		return this.request<{ job: RegistryJob }>(`/api/v1/jobs/${encodeURIComponent(id)}`, {
			method: 'PATCH',
			body: JSON.stringify(patch)
		});
	}

	deleteJob(id: string): Promise<{ ok: boolean; deleted: string }> {
		return this.request<{ ok: boolean; deleted: string }>(
			`/api/v1/jobs/${encodeURIComponent(id)}`,
			{
				method: 'DELETE'
			}
		);
	}

	getStats(
		params: { days?: number; jobId?: string; bucket?: 'hour' | 'day' } = {}
	): Promise<StatsResponse> {
		const qs = new URLSearchParams();
		if (params.days !== undefined) qs.set('days', String(params.days));
		if (params.jobId) qs.set('jobId', params.jobId);
		if (params.bucket) qs.set('bucket', params.bucket);
		const suffix = qs.toString() ? `?${qs.toString()}` : '';
		return this.request<StatsResponse>(`/api/v1/stats${suffix}`);
	}

	/** Time series behind the graphs (GET /api/v1/stats with jobId/bucket). */
	async getRunSeries(
		params: { jobId?: string; days?: number; bucket?: 'hour' | 'day' } = {}
	): Promise<RegistryRunSeries> {
		const res = await this.getStats(params);
		return (
			res.series ?? { bucket: params.bucket ?? 'day', windowDays: res.windowDays, buckets: [] }
		);
	}

	exportRegistry(): Promise<RegistryExport> {
		return this.request<RegistryExport>('/api/v1/export');
	}
}

export function heartbeatPayload(machineName: string): HeartbeatRequest {
	return { name: machineName, os: machineOsLabel(), cliVersion: CLI_VERSION };
}
