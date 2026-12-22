import { cronValidationError, isValidTimeZone } from './cron-parse';
import { validateJitterSeconds } from './jitter';
import { stringifyValue } from './text';

export {
	JITTER_DEFAULT_SECONDS,
	JITTER_MAX_SECONDS,
	JITTER_MIN_SECONDS,
	normalizeStoredJitterSeconds,
	validateJitterSeconds
} from './jitter';

/**
 * Pure HTTP-job validation + execution helpers, shared by the web/server
 * (`validateHttpJob`, used by the /cloud form, POST /api/v1/http/jobs and
 * PATCH /api/v1/jobs/:id) and by the quartu-cron Worker. Kept free of
 * server-only imports (D1, cloudflare:workers) so it is unit-testable.
 *
 * Defaults preserve the pre-method/body behaviour exactly: GET, no body,
 * and (with no expected status) 2xx/3xx counts as success.
 */

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];
export const HTTP_METHOD_DEFAULT: HttpMethod = 'GET';

/** Request bodies are capped at 16 KiB (UTF-8 bytes) — enough for JSON/webhook payloads. */
export const MAX_HTTP_BODY_BYTES = 16 * 1024;
export const HTTP_EXPECTED_STATUS_MIN = 100;
export const HTTP_EXPECTED_STATUS_MAX = 599;

export const HTTP_TIMEOUT_DEFAULT_MS = 60_000;
export const HTTP_TIMEOUT_MIN_MS = 1_000;
export const HTTP_TIMEOUT_MAX_MS = 300_000;

/** Placeholder shown wherever a header value / request body is redacted on a read path. */
export const REDACTED_HTTP_VALUE = '•••';

/** Parse a stored headers JSON string; malformed/absent/non-object becomes {}. */
export function parseJobHeaders(raw: string | null | undefined): Record<string, string> {
	if (!raw) return {};
	try {
		const parsed: unknown = JSON.parse(raw);
		if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof v === 'string') out[k] = v;
		}
		return out;
	} catch {
		return {};
	}
}

/** Stored/legacy method values degrade to GET (back-compat for pre-migration rows). */
export function normalizeStoredHttpMethod(raw: unknown): HttpMethod {
	if (typeof raw !== 'string') return HTTP_METHOD_DEFAULT;
	const method = raw.trim().toUpperCase() as HttpMethod;
	return (HTTP_METHODS as readonly string[]).includes(method) ? method : HTTP_METHOD_DEFAULT;
}

/** GET/HEAD must not carry a body (fetch rejects it; semantics say none). */
export function httpMethodAllowsBody(method: HttpMethod): boolean {
	return method !== 'GET' && method !== 'HEAD';
}

export function normalizeStoredExpectedStatus(raw: unknown): number | null {
	const value =
		typeof raw === 'number'
			? raw
			: typeof raw === 'string' && /^\d+$/.test(raw.trim())
				? Number(raw.trim())
				: null;
	return value !== null &&
		Number.isInteger(value) &&
		value >= HTTP_EXPECTED_STATUS_MIN &&
		value <= HTTP_EXPECTED_STATUS_MAX
		? value
		: null;
}

/**
 * Success rule: an explicit expected status must match exactly; otherwise
 * the legacy rule applies (2xx/3xx).
 */
export function isSuccessfulHttpStatus(
	status: number,
	expectedStatus: number | null | undefined
): boolean {
	if (expectedStatus !== null && expectedStatus !== undefined) return status === expectedStatus;
	return status >= 200 && status < 400;
}

/**
 * Redact a stored request body for every read path (web UI, API, CLI),
 * exactly like header values: the caller only learns "a body is set".
 * Only the cron Worker reads the raw value from D1.
 */
export function redactedHttpBody(raw: string | null | undefined): string | null {
	return raw ? REDACTED_HTTP_VALUE : null;
}

/**
 * Build the fetch init the cron Worker sends for a job. A body stored for a
 * GET/HEAD job (only possible via legacy/corrupt rows — validation rejects
 * it) is never sent, since fetch would throw.
 */
export function buildHttpRequestInit(input: {
	method?: unknown;
	body?: string | null;
	headers: Record<string, string>;
	timeoutMs: number;
}): RequestInit {
	const method = normalizeStoredHttpMethod(input.method);
	const init: RequestInit = {
		method,
		redirect: 'follow',
		headers: input.headers,
		signal: AbortSignal.timeout(input.timeoutMs)
	};
	if (input.body && httpMethodAllowsBody(method)) init.body = input.body;
	return init;
}

export interface HttpJobInput {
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
	/** Alias for method. */
	httpMethod?: string;
	body?: string | null;
	/** Alias for body. */
	data?: string | null;
	expectedStatus?: number | string | null;
	/** Alias for expectedStatus. */
	expectStatus?: number | string | null;
	/** Random delay before each scheduled fire, in seconds (0–JITTER_MAX_SECONDS). */
	jitterSeconds?: number | string | null;
	/** Alias for jitterSeconds. */
	jitter?: number | string | null;
	/** Idempotency for scripted setup: a same-name HTTP job is found, not duplicated. */
	ifNotExists?: boolean;
}

export interface ValidatedHttpJob {
	name: string;
	url: string;
	cronExpr: string;
	timezone: string;
	headers: Record<string, string>;
	timeoutMs: number;
	expectBodyPrefix: string | null;
	method: HttpMethod;
	/** Raw request body — secret-bearing; never returned on read paths (see redactedHttpBody). */
	body: string | null;
	expectedStatus: number | null;
	jitterSeconds: number;
}

const HTTP_HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
export const MAX_HTTP_HEADERS = 20;

function validateHeaders(raw: unknown): { headers: Record<string, string> } | { error: string } {
	if (raw === undefined || raw === null) return { headers: {} };
	if (typeof raw !== 'object' || Array.isArray(raw)) {
		return { error: 'headers must be an object of name: value pairs.' };
	}
	const entries = Object.entries(raw as Record<string, unknown>);
	if (entries.length > MAX_HTTP_HEADERS) {
		return { error: `At most ${MAX_HTTP_HEADERS} headers are allowed.` };
	}
	const out: Record<string, string> = {};
	for (const [name, value] of entries) {
		if (!HTTP_HEADER_NAME.test(name)) return { error: `Invalid header name: ${name}` };
		if (typeof value !== 'string') return { error: `Header ${name} value must be a string.` };
		if (/[\r\n]/.test(value)) return { error: `Header ${name} value contains newlines.` };
		if (value.length > 2048) return { error: `Header ${name} value is too long (max 2048 chars).` };
		out[name] = value;
	}
	return { headers: out };
}

function validateTimeoutMs(input: {
	timeoutMs?: unknown;
	timeoutSeconds?: unknown;
}): { timeoutMs: number } | { error: string } {
	let ms: number | undefined;
	if (typeof input.timeoutMs === 'number') ms = input.timeoutMs;
	else if (input.timeoutMs !== undefined) return { error: 'timeoutMs must be a number.' };
	if (typeof input.timeoutSeconds === 'number') ms = Math.round(input.timeoutSeconds * 1000);
	else if (input.timeoutSeconds !== undefined)
		return { error: 'timeout (seconds) must be a number.' };
	if (ms === undefined) return { timeoutMs: HTTP_TIMEOUT_DEFAULT_MS };
	if (!Number.isInteger(ms) || ms < HTTP_TIMEOUT_MIN_MS || ms > HTTP_TIMEOUT_MAX_MS) {
		return {
			error: `Timeout must be between ${HTTP_TIMEOUT_MIN_MS / 1000} and ${HTTP_TIMEOUT_MAX_MS / 1000} seconds.`
		};
	}
	return { timeoutMs: ms };
}

function validateExpectBodyPrefix(
	raw: unknown
): { expectBodyPrefix: string | null } | { error: string } {
	if (raw === undefined || raw === null) return { expectBodyPrefix: null };
	if (typeof raw !== 'string') return { error: 'expectBodyPrefix must be a string.' };
	const v = raw.trim();
	if (!v) return { expectBodyPrefix: null };
	if (v.length > 200) return { error: 'expectBodyPrefix is too long (max 200 chars).' };
	if (/[\r\n]/.test(v)) return { error: 'expectBodyPrefix must be a single line.' };
	return { expectBodyPrefix: v };
}

export function validateHttpMethod(raw: unknown): { method: HttpMethod } | { error: string } {
	if (raw === undefined || raw === null) return { method: HTTP_METHOD_DEFAULT };
	if (typeof raw !== 'string') return { error: 'method must be a string.' };
	const method = raw.trim().toUpperCase();
	if (!method) return { method: HTTP_METHOD_DEFAULT };
	if (!(HTTP_METHODS as readonly string[]).includes(method)) {
		return { error: `Method must be one of ${HTTP_METHODS.join(', ')}.` };
	}
	return { method: method as HttpMethod };
}

export function validateHttpBody(
	raw: unknown,
	method: HttpMethod
): { body: string | null } | { error: string } {
	if (raw === undefined || raw === null || raw === '') return { body: null };
	if (typeof raw !== 'string') return { error: 'body must be a string.' };
	if (!httpMethodAllowsBody(method)) {
		return {
			error: 'GET and HEAD requests cannot have a body — use POST, PUT, PATCH or DELETE.'
		};
	}
	if (new TextEncoder().encode(raw).length > MAX_HTTP_BODY_BYTES) {
		return { error: `Body is too long (max ${MAX_HTTP_BODY_BYTES} bytes / 16 KiB).` };
	}
	return { body: raw };
}

export function validateExpectedStatus(
	raw: unknown
): { expectedStatus: number | null } | { error: string } {
	if (raw === undefined || raw === null || raw === '') return { expectedStatus: null };
	const value =
		typeof raw === 'number'
			? raw
			: typeof raw === 'string' && /^\d+$/.test(raw.trim())
				? Number(raw.trim())
				: null;
	if (value === null || !Number.isInteger(value)) {
		return { error: 'expectedStatus must be a number.' };
	}
	if (value < HTTP_EXPECTED_STATUS_MIN || value > HTTP_EXPECTED_STATUS_MAX) {
		return {
			error: `Expected status must be between ${HTTP_EXPECTED_STATUS_MIN} and ${HTTP_EXPECTED_STATUS_MAX}.`
		};
	}
	return { expectedStatus: value };
}

/**
 * Validate/normalise HTTP-job fields exactly as the web /cloud form does.
 * Returns an error string, or the normalised fields on success.
 * Header- and body-bearing jobs must use https:// (values may be secrets).
 */
export function validateHttpJob(input: {
	name?: unknown;
	url?: unknown;
	cronExpr?: unknown;
	timezone?: unknown;
	headers?: unknown;
	timeoutMs?: unknown;
	timeoutSeconds?: unknown;
	expectBodyPrefix?: unknown;
	method?: unknown;
	httpMethod?: unknown;
	body?: unknown;
	data?: unknown;
	expectedStatus?: unknown;
	expectStatus?: unknown;
	jitterSeconds?: unknown;
	jitter?: unknown;
}): ValidatedHttpJob | { error: string } {
	const name = stringifyValue(input.name ?? '')
		.trim()
		.slice(0, 120);
	const urlRaw = stringifyValue(input.url ?? '').trim();
	const cronExpr = stringifyValue(input.cronExpr ?? '').trim();
	const timezone = stringifyValue(input.timezone ?? 'UTC').trim() || 'UTC';
	if (!name) return { error: 'Name is required.' };
	let url: URL;
	try {
		url = new URL(urlRaw);
		if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
	} catch {
		return { error: 'Enter a valid http(s) URL.' };
	}
	const headersResult = validateHeaders(input.headers);
	if ('error' in headersResult) return headersResult;
	const { headers } = headersResult;
	if (Object.keys(headers).length > 0 && url.protocol !== 'https:') {
		return { error: 'Jobs with headers require an https:// URL (header values may be secrets).' };
	}
	const timeoutResult = validateTimeoutMs(input);
	if ('error' in timeoutResult) return timeoutResult;
	const { timeoutMs } = timeoutResult;
	const prefixResult = validateExpectBodyPrefix(input.expectBodyPrefix);
	if ('error' in prefixResult) return prefixResult;
	const { expectBodyPrefix } = prefixResult;
	const methodResult = validateHttpMethod(input.method ?? input.httpMethod);
	if ('error' in methodResult) return methodResult;
	const { method } = methodResult;
	const bodyResult = validateHttpBody(input.body ?? input.data, method);
	if ('error' in bodyResult) return bodyResult;
	const { body } = bodyResult;
	if (body !== null && url.protocol !== 'https:') {
		return { error: 'Jobs with a request body require an https:// URL (bodies may be secrets).' };
	}
	const statusResult = validateExpectedStatus(input.expectedStatus ?? input.expectStatus);
	if ('error' in statusResult) return statusResult;
	const { expectedStatus } = statusResult;
	const jitterResult = validateJitterSeconds(input.jitterSeconds ?? input.jitter);
	if ('error' in jitterResult) return jitterResult;
	const { jitterSeconds } = jitterResult;
	const cronError = cronValidationError(cronExpr);
	if (cronError) {
		return { error: `Invalid cron expression: ${cronExpr} — ${cronError}` };
	}
	if (!isValidTimeZone(timezone)) {
		return { error: `Unknown timezone: ${timezone}` };
	}
	return {
		name,
		url: url.toString(),
		cronExpr,
		timezone,
		headers,
		timeoutMs,
		expectBodyPrefix,
		method,
		body,
		expectedStatus,
		jitterSeconds
	};
}
