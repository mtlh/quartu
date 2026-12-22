import type { HttpMethod } from './http-job';

export type { HttpMethod };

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
	/** HTTP jobs only: request method (default GET; meaningless for local/cloud jobs). */
	method: HttpMethod;
	/**
	 * HTTP-job request body. On every read path (web UI, API, CLI) it is
	 * REDACTED to '•••' when set — only the cron Worker reads the raw value
	 * from D1. Use `bodySet` for the "set" indicator.
	 */
	body: string | null;
	/** Whether an HTTP job carries a request body (the body itself is never shown on reads). */
	bodySet: boolean;
	/** HTTP jobs only: exact expected response status, or null for the legacy 2xx/3xx rule. */
	expectedStatus: number | null;
	/** Random delay in seconds applied to scheduled fires only (0 = off). */
	jitterSeconds: number;
	cwd: string | null;
	nativeSchedule: string | null;
	enabled: boolean;
	tags: string[];
	lastRunAt: string | null;
	nextRunAt: string | null;
	lastStatus: JobStatus;
	/**
	 * HTTP status code received by the last HTTP run (100–599), or null for
	 * local jobs / runs that never got a response. Drives the status colour.
	 */
	lastStatusCode: number | null;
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
	/** finishedAt − startedAt in ms, or null when either bound is missing/unparseable. */
	durationMs: number | null;
	/** HTTP status code the run received (HTTP jobs only); null for local runs / no response. */
	httpStatusCode: number | null;
}

/** Aggregates over a stated trailing window (default 30 days). successRate is 0–1. */
export interface RunStats {
	windowDays: number;
	runCount: number;
	successCount: number;
	failureCount: number;
	/** successes / runs with a recorded exit code; null when there are none. */
	successRate: number | null;
	avgDurationMs: number | null;
	maxDurationMs: number | null;
}

export type AuditActorKind = 'machine' | 'session' | 'system';

/** One secret-free registry-mutation record (see migrations/0006). */
export interface AuditEvent {
	id: string;
	actorKind: AuditActorKind;
	/** Machine id / token id for machine actors; null for session/system. */
	actorRef: string | null;
	action: string;
	targetType: string;
	targetId: string | null;
	summary: string;
	createdAt: string;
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
