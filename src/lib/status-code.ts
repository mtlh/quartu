import type { JobStatus } from './types';

/**
 * Pure status-code → badge mapping, shared by the job table, job page and
 * run history so a status always gets the same colour + label everywhere.
 *
 * Colour follows the HTTP status class when the last run recorded one
 * (1xx/3xx blue, 2xx green, 4xx amber, 5xx red) — except a failed run never
 * gets the success colour, since it may have failed on an expected-status or
 * body-prefix mismatch despite a 2xx response. Without a code (local jobs,
 * never run, or a network failure) colour follows `lastStatus` itself. Legacy
 * HTTP runs without the structured column fall back to parsing their stdout.
 * The text label always carries the meaning; colour is never the only signal.
 */
export interface StatusBadge {
	label: string;
	/** Badge modifier class: ok | failed | warn | info | running | off | '' (unknown). */
	className: string;
}

/** Coerce an unknown stored value to a valid HTTP status code, or null. */
export function normalizeHttpStatusCode(value: unknown): number | null {
	if (typeof value !== 'number' || !Number.isInteger(value)) return null;
	return value >= 100 && value <= 599 ? value : null;
}

/**
 * Extract the HTTP status code from an HTTP run's stdout, whose first line is
 * `HTTP <code> <url>`. Needed for runs recorded before the structured
 * `http_status_code` column existed (or while the cron Worker was older).
 */
export function parseHttpStatusCodeFromOutput(stdout: unknown): number | null {
	if (typeof stdout !== 'string') return null;
	const match = /^HTTP\s+(\d{3})(?:\s|$)/.exec(stdout);
	if (!match) return null;
	return normalizeHttpStatusCode(Number(match[1]));
}

/**
 * Resolve a run's HTTP status code: prefer the stored column, then fall back
 * to the legacy `HTTP <code>` line in stdout. Local runs have neither.
 */
export function httpStatusCodeFromRun(run: {
	httpStatusCode?: unknown;
	stdout?: unknown;
}): number | null {
	return normalizeHttpStatusCode(run.httpStatusCode) ?? parseHttpStatusCodeFromOutput(run.stdout);
}

function classForStatusCode(code: number): string {
	if (code >= 500) return 'failed';
	if (code >= 400) return 'warn';
	if (code >= 300) return 'info';
	if (code >= 200) return 'ok';
	return 'info';
}

function statusWord(status: JobStatus): string | null {
	if (status === 'ok' || status === 'failed' || status === 'running') return status;
	return null;
}

/** Badge for a job's last status in the jobs table / job page. */
export function jobStatusBadge(input: {
	enabled: boolean;
	status: JobStatus;
	code: number | null;
}): StatusBadge {
	if (!input.enabled) return { label: 'disabled', className: 'off' };
	if (input.status === 'running') return { label: 'running', className: 'running' };
	const code = normalizeHttpStatusCode(input.code);
	if (code !== null) {
		const word = statusWord(input.status);
		const className =
			input.status === 'failed' && classForStatusCode(code) === 'ok'
				? 'failed'
				: classForStatusCode(code);
		return { label: word ? `${code} ${word}` : `${code}`, className };
	}
	if (input.status === 'ok') return { label: 'ok', className: 'ok' };
	if (input.status === 'failed') return { label: 'failed', className: 'failed' };
	return { label: 'unknown', className: '' };
}

/** Badge for one recorded run; null when the run has no outcome yet. */
export function runStatusBadge(run: {
	exitCode: number | null;
	httpStatusCode: number | null;
}): StatusBadge | null {
	const code = normalizeHttpStatusCode(run.httpStatusCode);
	if (code !== null) {
		const className =
			run.exitCode !== null && run.exitCode !== 0 && classForStatusCode(code) === 'ok'
				? 'failed'
				: classForStatusCode(code);
		return { label: `HTTP ${code}`, className };
	}
	if (run.exitCode === null) return null;
	return run.exitCode === 0
		? { label: 'exit 0', className: 'ok' }
		: { label: `exit ${run.exitCode}`, className: 'failed' };
}
