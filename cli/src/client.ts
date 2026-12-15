import { createHash } from 'node:crypto';
import { CLI_VERSION, machineOsLabel } from './config.js';

/**
 * SHA-256 fingerprint of a local job command. This is the ONLY thing about
 * the command that ever leaves the machine: the server can detect that the
 * command changed without learning what it is (paths, args, inline secrets).
 */
export function commandFingerprint(command: string): string {
	return createHash('sha256').update(command).digest('hex');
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
		const timer = setTimeout(() => controller.abort(), this.timeoutMs);
		let res: Response;
		try {
			res = await this.fetchFn(`${this.serverUrl}${path}`, {
				...init,
				signal: controller.signal,
				headers: {
					Authorization: `Bearer ${this.token}`,
					Accept: 'application/json',
					...(init?.body ? { 'Content-Type': 'application/json' } : {}),
					...(init?.headers ?? {})
				}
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
}

export function heartbeatPayload(machineName: string): HeartbeatRequest {
	return { name: machineName, os: machineOsLabel(), cliVersion: CLI_VERSION };
}
