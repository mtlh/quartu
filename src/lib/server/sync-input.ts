import { JITTER_MAX_SECONDS } from '../jitter.ts';

const JSON_BODY_REQUIRED = 'JSON body required.';
/**
 * Pure request-shape validation for the machine-token write endpoints
 * (`POST /api/v1/sync`, `POST /api/v1/cloud/sync`, `POST /api/v1/runs`).
 *
 * D1 binds reject non-primitive values with opaque runtime errors (and
 * `resolveCommandFingerprint` called `.trim()` on a JSON object), which turned
 * malformed but authenticated payloads into HTTP 500s. Returning a concrete
 * 400 message keeps bad client input out of error-rate telemetry.
 */

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringOrNullOrUndefined(value: unknown): value is string | null | undefined {
	return value === undefined || value === null || typeof value === 'string';
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

export function validateSyncJob(raw: unknown, index: number): string | null {
	if (!isRecord(raw)) return `jobs[${index}] must be an object.`;
	if (!isNonEmptyString(raw.nativeId)) return `jobs[${index}].nativeId must be a non-empty string.`;
	if (!isNonEmptyString(raw.name)) return `jobs[${index}].name must be a non-empty string.`;
	for (const key of [
		'cronExpr',
		'timezone',
		'commandFingerprint',
		'command',
		'nativeSchedule',
		'nextRunAt',
		'lastStatus'
	] as const) {
		if (!isStringOrNullOrUndefined(raw[key])) {
			return `jobs[${index}].${key} must be a string or null.`;
		}
	}
	if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
		return `jobs[${index}].enabled must be a boolean.`;
	}
	if (raw.jitterSeconds !== undefined && raw.jitterSeconds !== null) {
		if (
			typeof raw.jitterSeconds !== 'number' ||
			!Number.isInteger(raw.jitterSeconds) ||
			raw.jitterSeconds < 0 ||
			raw.jitterSeconds > JITTER_MAX_SECONDS
		) {
			return `jobs[${index}].jitterSeconds must be a whole number of seconds between 0 and ${JITTER_MAX_SECONDS}.`;
		}
	}
	return null;
}

export function validateSyncRequest(body: unknown): string | null {
	if (!isRecord(body)) return JSON_BODY_REQUIRED;
	const machine = body.machine;
	if (!isRecord(machine)) return 'machine object is required.';
	if (!isNonEmptyString(machine.name)) return 'machine.name must be a non-empty string.';
	if (machine.os !== undefined && typeof machine.os !== 'string') {
		return 'machine.os must be a string.';
	}
	if (machine.cliVersion !== undefined && typeof machine.cliVersion !== 'string') {
		return 'machine.cliVersion must be a string.';
	}
	if (!Array.isArray(body.jobs)) return 'jobs[] is required.';
	const jobs = body.jobs as unknown[];
	for (let i = 0; i < jobs.length; i++) {
		const error = validateSyncJob(jobs[i], i);
		if (error) return error;
	}
	return null;
}

export function validateCloudSyncRequest(body: unknown): string | null {
	if (!isRecord(body)) return JSON_BODY_REQUIRED;
	if (!Array.isArray(body.jobs) || body.jobs.length === 0) return 'jobs[] must be non-empty.';
	const jobs = body.jobs as unknown[];
	for (let i = 0; i < jobs.length; i++) {
		const job = jobs[i];
		if (!isRecord(job)) return `jobs[${i}] must be an object.`;
		if (!isNonEmptyString(job.nativeId)) return `jobs[${i}].nativeId must be a non-empty string.`;
		if (!isNonEmptyString(job.name)) return `jobs[${i}].name must be a non-empty string.`;
		if (!isNonEmptyString(job.cronExpr)) return `jobs[${i}].cronExpr must be a non-empty string.`;
		if (!isStringOrNullOrUndefined(job.timezone)) {
			return `jobs[${i}].timezone must be a string or null.`;
		}
		if (job.enabled !== undefined && typeof job.enabled !== 'boolean') {
			return `jobs[${i}].enabled must be a boolean.`;
		}
		if (!isStringOrNullOrUndefined(job.nextRunAt)) {
			return `jobs[${i}].nextRunAt must be a string or null.`;
		}
	}
	return null;
}

export function validateRunReport(body: unknown): string | null {
	if (!isRecord(body)) return JSON_BODY_REQUIRED;
	if (!isNonEmptyString(body.nativeId)) return 'nativeId must be a non-empty string.';
	if (typeof body.exitCode !== 'number' || !Number.isFinite(body.exitCode)) {
		return 'numeric exitCode is required.';
	}
	for (const key of ['startedAt', 'finishedAt', 'trigger'] as const) {
		if (body[key] !== undefined && typeof body[key] !== 'string') {
			return `${key} must be a string.`;
		}
	}
	return null;
}
