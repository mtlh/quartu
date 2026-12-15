export type JobTarget = 'local' | 'cloud' | 'http';
export type JobStatus = 'ok' | 'failed' | 'running' | 'unknown' | null;

export interface Job {
	id: string;
	name: string;
	target: JobTarget;
	machineId: string | null;
	machineName: string | null;
	source: string;
	nativeId: string | null;
	cronExpr: string | null;
	timezone: string;
	command: string;
	/** SHA-256 of the local command (local jobs); plaintext never synced. */
	commandFingerprint: string | null;
	url: string | null;
	/**
	 * HTTP-job request headers. On every read path (web UI, API, CLI) values
	 * are REDACTED to '•••' — only the cron Worker reads raw values from D1.
	 */
	headers: Record<string, string>;
	/** Per-job fetch timeout for HTTP jobs (ms, 1000–300000; default 60000). */
	timeoutMs: number;
	/** HTTP jobs only: run counts as success only if the trimmed body starts with this. */
	expectBodyPrefix: string | null;
	cwd: string | null;
	nativeSchedule: string | null;
	enabled: boolean;
	tags: string[];
	lastRunAt: string | null;
	nextRunAt: string | null;
	lastStatus: JobStatus;
	createdAt: string;
	updatedAt: string;
}

export interface Run {
	id: string;
	jobId: string;
	jobName: string;
	startedAt: string;
	finishedAt: string | null;
	exitCode: number | null;
	trigger: string;
	stdout: string;
	stderr: string;
}

export interface Machine {
	id: string;
	name: string;
	os: string;
	cliVersion: string;
	lastSeenAt: string | null;
	createdAt: string;
	online: boolean;
}

export interface TokenInfo {
	id: string;
	label: string;
	machineId: string | null;
	createdAt: string;
	lastUsedAt: string | null;
}
