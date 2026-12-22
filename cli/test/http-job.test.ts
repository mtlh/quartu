import { describe, expect, it } from 'vitest';
import { stringifyValue } from '../../src/lib/text.js';
import {
	buildHttpRequestInit,
	isSuccessfulHttpStatus,
	MAX_HTTP_BODY_BYTES,
	normalizeStoredExpectedStatus,
	normalizeStoredHttpMethod,
	parseJobHeaders,
	REDACTED_HTTP_VALUE,
	redactedHttpBody,
	validateHttpJob
} from '../../src/lib/http-job.js';

const base = {
	name: 'ping',
	url: 'https://example.com/healthz',
	cronExpr: '*/15 * * * *'
};

describe('validateHttpJob: method/body/expected-status defaults (back-compat)', () => {
	it('minimal input defaults to GET, no body, no expected status, jitter 0', () => {
		const v = validateHttpJob(base);
		if ('error' in v) throw new Error(v.error);
		expect(v.method).toBe('GET');
		expect(v.body).toBeNull();
		expect(v.expectedStatus).toBeNull();
		expect(v.timeoutMs).toBe(60_000);
		expect(v.expectBodyPrefix).toBeNull();
		expect(v.jitterSeconds).toBe(0);
	});

	it('empty-string/null body and status normalise to null', () => {
		const v = validateHttpJob({ ...base, method: 'POST', body: '', expectedStatus: '' });
		if ('error' in v) throw new Error(v.error);
		expect(v.body).toBeNull();
		expect(v.expectedStatus).toBeNull();
		const v2 = validateHttpJob({ ...base, method: 'POST', body: null, expectedStatus: null });
		if ('error' in v2) throw new Error(v2.error);
		expect(v2.body).toBeNull();
		expect(v2.expectedStatus).toBeNull();
	});

	it('plain http GET with no headers/body still validates (legacy behaviour)', () => {
		const v = validateHttpJob({ ...base, url: 'http://example.com/healthz' });
		expect('error' in v).toBe(false);
	});
});

describe('validateHttpJob: method allowlist', () => {
	it('accepts GET/POST/PUT/PATCH/DELETE/HEAD, case-insensitively', () => {
		for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'post', 'Head']) {
			const v = validateHttpJob({ ...base, method: m });
			if ('error' in v) throw new Error(`${m}: ${v.error}`);
			expect(v.method).toBe(m.toUpperCase());
		}
	});

	it('rejects unknown/other methods and non-strings', () => {
		for (const m of ['FETCH', 'OPTIONS', 'TRACE', 'CONNECT', 'GETS', 42, true]) {
			const v = validateHttpJob({ ...base, method: m });
			expect('error' in v, String(m)).toBe(true);
			if ('error' in v) expect(v.error).toMatch(/Method must be one of|method must be a string/);
		}
	});

	it('httpMethod alias is honoured', () => {
		const v = validateHttpJob({ ...base, httpMethod: 'PUT' });
		if ('error' in v) throw new Error(v.error);
		expect(v.method).toBe('PUT');
	});
});

describe('validateHttpJob: body rules', () => {
	it('POST/PUT/PATCH/DELETE bodies are preserved as-is', () => {
		for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
			const body = '  {"hello":"world"}  ';
			const v = validateHttpJob({ ...base, method: m, body });
			if ('error' in v) throw new Error(`${m}: ${v.error}`);
			expect(v.body).toBe(body);
		}
		const aliased = validateHttpJob({ ...base, method: 'POST', data: 'payload' });
		if ('error' in aliased) throw new Error(aliased.error);
		expect(aliased.body).toBe('payload');
	});

	it('GET and HEAD cannot carry a body', () => {
		for (const m of ['GET', 'HEAD', undefined]) {
			const v = validateHttpJob({ ...base, method: m, body: 'x' });
			expect('error' in v, String(m)).toBe(true);
			if ('error' in v) expect(v.error).toMatch(/cannot have a body/);
		}
	});

	it('a body requires https:// (same rule as headers)', () => {
		const v = validateHttpJob({
			...base,
			url: 'http://example.com/hook',
			method: 'POST',
			body: 'secret-payload'
		});
		expect('error' in v).toBe(true);
		if ('error' in v) expect(v.error).toMatch(/https:\/\//);
		const ok = validateHttpJob({ ...base, method: 'POST', body: 'secret-payload' });
		expect('error' in ok).toBe(false);
	});

	it('body cap is 16 KiB of UTF-8 bytes', () => {
		const atCap = 'x'.repeat(MAX_HTTP_BODY_BYTES);
		const ok = validateHttpJob({ ...base, method: 'POST', body: atCap });
		expect('error' in ok).toBe(false);
		const over = validateHttpJob({ ...base, method: 'POST', body: atCap + 'x' });
		expect('error' in over).toBe(true);
		if ('error' in over) expect(over.error).toMatch(/16 KiB/);
		// Multibyte chars count by bytes, not code units: 8193 × 'é' (2 bytes) > cap.
		const multibyte = validateHttpJob({ ...base, method: 'POST', body: 'é'.repeat(8193) });
		expect('error' in multibyte).toBe(true);
	});

	it('non-string bodies are rejected', () => {
		for (const b of [42, { a: 1 }, ['x']]) {
			const v = validateHttpJob({ ...base, method: 'POST', body: b });
			expect('error' in v).toBe(true);
		}
	});
});

describe('validateHttpJob: jitter', () => {
	it('accepts whole seconds 0–300 and aliases jitter/jitterSeconds', () => {
		for (const [input, expected] of [
			[undefined, 0],
			[0, 0],
			[30, 30],
			['45', 45],
			[' 300 ', 300]
		] as const) {
			const v = validateHttpJob({ ...base, jitterSeconds: input });
			if ('error' in v) throw new Error(`${String(input)}: ${v.error}`);
			expect(v.jitterSeconds).toBe(expected);
		}
		const alias = validateHttpJob({ ...base, jitter: '15' });
		if ('error' in alias) throw new Error(alias.error);
		expect(alias.jitterSeconds).toBe(15);
	});

	it('rejects out-of-range, fractional and non-numeric values', () => {
		for (const bad of [-1, 301, 1.5, '1.5', 'abc', true, {}]) {
			const v = validateHttpJob({ ...base, jitterSeconds: bad });
			expect('error' in v, stringifyValue(bad)).toBe(true);
			if ('error' in v) expect(v.error).toMatch(/Jitter/);
		}
	});
});

describe('validateHttpJob: expected status', () => {
	it('accepts integers and numeric strings in 100–599', () => {
		for (const [input, expected] of [
			[200, 200],
			[201, 201],
			['404', 404],
			[100, 100],
			[599, 599]
		] as const) {
			const v = validateHttpJob({ ...base, expectedStatus: input });
			if ('error' in v) throw new Error(`${input}: ${v.error}`);
			expect(v.expectedStatus).toBe(expected);
		}
		const aliased = validateHttpJob({ ...base, expectStatus: 204 });
		if ('error' in aliased) throw new Error(aliased.error);
		expect(aliased.expectedStatus).toBe(204);
	});

	it('rejects out-of-range, fractional and non-numeric values', () => {
		for (const s of [99, 600, 0, -1, 200.5, 'abc', '20x', true, {}]) {
			const v = validateHttpJob({ ...base, expectedStatus: s });
			expect('error' in v, stringifyValue(s)).toBe(true);
		}
	});
});

describe('stored headers parsing (shared by db.ts + cron Worker)', () => {
	it('parses a stored headers object, keeping only string values', () => {
		expect(parseJobHeaders(JSON.stringify({ 'X-A': '1', 'X-B': 'two' }))).toEqual({
			'X-A': '1',
			'X-B': 'two'
		});
		expect(parseJobHeaders(JSON.stringify({ 'X-A': 1, 'X-B': 'two', 'X-C': null }))).toEqual({
			'X-B': 'two'
		});
	});

	it('degrades malformed/absent/non-object JSON to {}', () => {
		for (const raw of [undefined, null, '', '{not json', '[]', 'null', '"x"', '42']) {
			expect(parseJobHeaders(raw), String(raw)).toEqual({});
		}
	});
});

describe('body redaction on read paths', () => {
	it('redactedHttpBody masks any set body and never leaks content', () => {
		const secret = '{"token":"sup3r-s3cret-body"}';
		expect(REDACTED_HTTP_VALUE).toBe('•••');
		expect(redactedHttpBody(secret)).toBe(REDACTED_HTTP_VALUE);
		expect(redactedHttpBody(null)).toBeNull();
		expect(redactedHttpBody(undefined)).toBeNull();
		expect(redactedHttpBody('')).toBeNull();
		expect(JSON.stringify({ body: redactedHttpBody(secret) })).not.toContain('sup3r-s3cret-body');
	});
});

describe('stored-value normalisation (worker + row mapping)', () => {
	it('unknown/missing stored methods degrade to GET', () => {
		expect(normalizeStoredHttpMethod(undefined)).toBe('GET');
		expect(normalizeStoredHttpMethod(null)).toBe('GET');
		expect(normalizeStoredHttpMethod('post')).toBe('POST');
		expect(normalizeStoredHttpMethod('BOGUS')).toBe('GET');
		expect(normalizeStoredHttpMethod(42)).toBe('GET');
	});

	it('stored expected statuses outside 100–599 degrade to null', () => {
		expect(normalizeStoredExpectedStatus(201)).toBe(201);
		expect(normalizeStoredExpectedStatus(null)).toBeNull();
		expect(normalizeStoredExpectedStatus(undefined)).toBeNull();
		expect(normalizeStoredExpectedStatus(99)).toBeNull();
		expect(normalizeStoredExpectedStatus(600)).toBeNull();
	});
});

describe('worker execution seam (buildHttpRequestInit + success rule)', () => {
	it('sends method, body and headers; honours timeout signal', () => {
		const init = buildHttpRequestInit({
			method: 'POST',
			body: '{"a":1}',
			headers: { 'Content-Type': 'application/json', 'X-Cron-Secret': 's3cret' },
			timeoutMs: 30_000
		});
		expect(init.method).toBe('POST');
		expect(init.body).toBe('{"a":1}');
		expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' });
		expect(init.signal).toBeInstanceOf(AbortSignal);
	});

	it('defaults to a bare GET with no body', () => {
		const init = buildHttpRequestInit({ headers: {}, timeoutMs: 60_000 });
		expect(init.method).toBe('GET');
		expect(init.body).toBeUndefined();
	});

	it('never sends a body on GET/HEAD even if one is stored (legacy rows)', () => {
		for (const m of ['GET', 'HEAD']) {
			const init = buildHttpRequestInit({ method: m, body: 'x', headers: {}, timeoutMs: 1000 });
			expect(init.method).toBe(m);
			expect(init.body).toBeUndefined();
		}
	});

	it('DELETE carries a body when set', () => {
		const init = buildHttpRequestInit({
			method: 'DELETE',
			body: 'reason',
			headers: {},
			timeoutMs: 1000
		});
		expect(init.body).toBe('reason');
	});

	it('success: legacy 2xx/3xx rule when no expected status', () => {
		for (const s of [200, 201, 204, 301, 302]) expect(isSuccessfulHttpStatus(s, null)).toBe(true);
		for (const s of [100, 199, 400, 404, 500]) expect(isSuccessfulHttpStatus(s, null)).toBe(false);
		expect(isSuccessfulHttpStatus(200, undefined)).toBe(true);
	});

	it('success: exact match when an expected status is set', () => {
		expect(isSuccessfulHttpStatus(201, 201)).toBe(true);
		expect(isSuccessfulHttpStatus(200, 201)).toBe(false);
		expect(isSuccessfulHttpStatus(204, 201)).toBe(false);
		expect(isSuccessfulHttpStatus(404, 404)).toBe(true);
	});
});
