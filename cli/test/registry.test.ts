import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stringifyValue } from '../../src/lib/text.js';
import {
	parseExpectStatusFlag,
	parseHeaderFlags,
	parseHttpBodyFlag,
	parseHttpMethodFlag,
	parseJitterFlag,
	QuartuClient,
	sparkline,
	type RegistryJob
} from '../src/client.js';
import { isValidCron, isValidTimeZone } from '../src/cron.js';
import { parseProjectConfig, removeProjectJob, upsertProjectJob } from '../src/config.js';

const EVERY_15_MIN = '*/15 * * * *';
const SERVER_URL = 'https://q.example.com';

function fakeFetch(capture: { url: string; init?: RequestInit }[], body: unknown) {
	return vi.fn(async (url: string, init?: RequestInit) => {
		capture.push({ url, init });
		return new Response(JSON.stringify(body), { status: 200 });
	});
}

const job = {
	id: 'j1',
	name: 'ping',
	target: 'http',
	machineId: null,
	machineName: null,
	source: 'manual',
	nativeId: null,
	cronExpr: EVERY_15_MIN,
	timezone: 'UTC',
	command: '',
	commandFingerprint: null,
	url: 'https://example.com/healthz',
	headers: { 'X-Cron-Secret': '•••' },
	timeoutMs: 60000,
	expectBodyPrefix: null,
	method: 'POST',
	body: '•••',
	bodySet: true,
	expectedStatus: 201,
	jitterSeconds: 0,
	cwd: null,
	nativeSchedule: null,
	enabled: true,
	tags: [],
	lastRunAt: null,
	nextRunAt: null,
	lastStatus: null,
	createdAt: '2026-01-01T00:00:00.000Z',
	updatedAt: '2026-01-01T00:00:00.000Z'
} satisfies RegistryJob;

describe('registry client (web parity)', () => {
	it('listJobs encodes targets/search/enabled', async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const client = new QuartuClient({
			serverUrl: 'https://q.example.com/',
			token: 'qt_x',
			fetchFn: fakeFetch(calls, { jobs: [job] }) as unknown as typeof fetch
		});
		const res = await client.listJobs({
			targets: ['cloud', 'http'],
			search: 'pi ng',
			enabled: true
		});
		expect(res.jobs[0]?.name).toBe('ping');
		expect(calls[0]?.url).toBe(
			'https://q.example.com/api/v1/jobs?targets=cloud%2Chttp&q=pi+ng&enabled=true'
		);
		expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe('Bearer qt_x');
	});

	it('createHttpJob / patchJob / deleteJob hit the registry endpoints', async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const client = new QuartuClient({
			serverUrl: SERVER_URL,
			token: 'qt_x',
			fetchFn: fakeFetch(calls, {
				job,
				created: true,
				ok: true,
				deleted: 'j1'
			}) as unknown as typeof fetch
		});
		const created = await client.createHttpJob({
			name: 'ping',
			url: 'https://example.com/healthz',
			cronExpr: EVERY_15_MIN,
			headers: { 'X-Cron-Secret': 's3cret' },
			timeoutSeconds: 90,
			expectBodyPrefix: 'ok',
			method: 'POST',
			body: '{"hello":"world"}',
			expectedStatus: 201,
			jitterSeconds: 25,
			ifNotExists: true
		});
		expect(created.created).toBe(true);
		expect(calls[0]?.url).toBe('https://q.example.com/api/v1/http/jobs');
		expect(calls[0]?.init?.method).toBe('POST');
		expect(JSON.parse(stringifyValue(calls[0]?.init?.body))).toMatchObject({
			name: 'ping',
			headers: { 'X-Cron-Secret': 's3cret' },
			timeoutSeconds: 90,
			expectBodyPrefix: 'ok',
			method: 'POST',
			body: '{"hello":"world"}',
			expectedStatus: 201,
			jitterSeconds: 25,
			ifNotExists: true
		});
		// Server responses never carry real header values back.
		expect(created.job.headers['X-Cron-Secret']).toBe('•••');
		// Nor the real request body — reads carry only the redacted marker + set flag.
		expect(created.job.body).toBe('•••');
		expect(created.job.bodySet).toBe(true);
		expect(created.job.method).toBe('POST');
		expect(created.job.expectedStatus).toBe(201);

		await client.patchJob('j1', { enabled: false });
		expect(calls[1]?.url).toBe('https://q.example.com/api/v1/jobs/j1');
		expect(calls[1]?.init?.method).toBe('PATCH');
		expect(JSON.parse(stringifyValue(calls[1]?.init?.body))).toEqual({ enabled: false });

		await client.deleteJob('j1');
		expect(calls[2]?.init?.method).toBe('DELETE');
		// Bodiless DELETE still sends JSON content type (SvelteKit CSRF guard).
		expect((calls[2]?.init?.headers as Record<string, string>)['Content-Type']).toBe(
			'application/json'
		);
	});

	it('listRuns / listMachines / getJob encode params', async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const client = new QuartuClient({
			serverUrl: SERVER_URL,
			token: 'qt_x',
			fetchFn: fakeFetch(calls, {
				runs: [],
				machines: [],
				job,
				previews: []
			}) as unknown as typeof fetch
		});
		await client.listRuns({ jobId: 'j1', limit: 5 });
		expect(calls[0]?.url).toBe('https://q.example.com/api/v1/runs?jobId=j1&limit=5');
		await client.listMachines();
		expect(calls[1]?.url).toBe('https://q.example.com/api/v1/machines');
		await client.getJob('j1');
		expect(calls[2]?.url).toBe('https://q.example.com/api/v1/jobs/j1');
	});
});

describe('parseHeaderFlags', () => {
	it('parses "Name: value" and "Name=value", expanding ${QUARTU_*} only', () => {
		const env = { QUARTU_CRON_SECRET: 's3cret', OTHER: 'nope' };
		expect(
			parseHeaderFlags(
				['X-Cron-Secret:${QUARTU_CRON_SECRET}', 'Authorization=Bearer ${OTHER}'],
				env
			)
		).toEqual({ 'X-Cron-Secret': 's3cret', Authorization: 'Bearer ${OTHER}' });
	});

	it('keeps colons inside values and trims', () => {
		expect(parseHeaderFlags(['X-Ts: 2026-12-15T18:00:00Z '], {})).toEqual({
			'X-Ts': '2026-12-15T18:00:00Z'
		});
	});

	it('rejects entries without a separator', () => {
		expect(() => parseHeaderFlags(['NoSeparator'], {})).toThrow(/expected "Name: value"/);
	});
});

describe('add-http method/body/expect-status flag parsing', () => {
	it('parseHttpMethodFlag uppercases, defaults to undefined, rejects unknown methods', () => {
		expect(parseHttpMethodFlag(undefined)).toBeUndefined();
		expect(parseHttpMethodFlag('post')).toBe('POST');
		expect(parseHttpMethodFlag(' HEAD ')).toBe('HEAD');
		for (const bad of ['FETCH', 'OPTIONS', '', 'GETS']) {
			expect(() => parseHttpMethodFlag(bad), bad).toThrow(/--method/);
		}
	});

	it('parseExpectStatusFlag accepts 100–599 only', () => {
		expect(parseExpectStatusFlag(undefined)).toBeUndefined();
		expect(parseExpectStatusFlag('201')).toBe(201);
		expect(parseExpectStatusFlag(' 404 ')).toBe(404);
		for (const bad of ['99', '600', 'abc', '200.5', '']) {
			expect(() => parseExpectStatusFlag(bad), bad).toThrow(/--expect-status/);
		}
	});

	it('parseJitterFlag accepts whole seconds 0–300 only', () => {
		expect(parseJitterFlag(undefined)).toBeUndefined();
		expect(parseJitterFlag('0')).toBe(0);
		expect(parseJitterFlag(' 45 ')).toBe(45);
		expect(parseJitterFlag('300')).toBe(300);
		for (const bad of ['-1', '301', '1.5', 'abc', '']) {
			expect(() => parseJitterFlag(bad), bad).toThrow(/--jitter/);
		}
	});

	it('parseHttpBodyFlag env-expands ${QUARTU_*} only', () => {
		const env = { QUARTU_TOKEN: 's3cret', OTHER: 'nope' };
		expect(parseHttpBodyFlag(undefined, env)).toBeUndefined();
		expect(parseHttpBodyFlag('{"t":"${QUARTU_TOKEN}","o":"${OTHER}"}', env)).toBe(
			'{"t":"s3cret","o":"${OTHER}"}'
		);
		expect(parseHttpBodyFlag('plain', env)).toBe('plain');
	});
});

describe('cron validator (canonical parser via the CLI shim)', () => {
	it('accepts the extended dialect', () => {
		for (const expr of [
			'* * * * *',
			EVERY_15_MIN,
			'0 3 * * *',
			'0 9 1,15 * 1-5',
			'30 4 29 2 *',
			'0 3 * JAN *',
			'0 9 * * MON-FRI',
			'@daily',
			'@weekly',
			'0 9 ? * MON',
			'0 9 L * *',
			'0 9 15W * *',
			'0 9 * * 5#3'
		]) {
			expect(isValidCron(expr), expr).toBe(true);
		}
	});

	it('rejects out-of-range / malformed / unsupported fields', () => {
		for (const expr of [
			'61 * * * *',
			'* 24 * * *',
			'* * 0 * *',
			'* * * 13 *',
			'* * * * 8',
			'0 3 * *',
			'0 3 * * * *',
			'*/0 * * * *',
			'5-1 * * * *',
			'0 3 * * * * *',
			'@reboot',
			'0 9 L-3 * *',
			''
		]) {
			expect(isValidCron(expr), expr).toBe(false);
		}
	});

	it('validates IANA timezones', () => {
		expect(isValidTimeZone('Europe/London')).toBe(true);
		expect(isValidTimeZone('UTC')).toBe(true);
		expect(isValidTimeZone('Mars/Olympus')).toBe(false);
	});
});

describe('project job add/remove', () => {
	let dir: string;
	let file: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'quartu-test-'));
		file = join(dir, '.quartu.json');
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it('add creates the file, then a second job appends', () => {
		upsertProjectJob(file, {
			id: 'nightly',
			name: 'Nightly',
			cron: '0 3 * * *',
			cmd: 'backup.cmd'
		});
		upsertProjectJob(file, {
			id: 'hourly',
			name: 'Hourly',
			cron: '0 * * * *',
			cmd: 'tick.cmd',
			env: { MODE: 'prod' }
		});
		const cfg = parseProjectConfig(JSON.parse(readFileSync(file, 'utf8')) as unknown);
		expect(cfg.jobs.map((j) => j.id)).toEqual(['nightly', 'hourly']);
		expect(cfg.jobs[1]?.env).toEqual({ MODE: 'prod' });
	});

	it('add refuses duplicates unless replace', () => {
		upsertProjectJob(file, { id: 'a', name: 'A', cron: '0 3 * * *', cmd: 'a.cmd' });
		expect(() =>
			upsertProjectJob(file, { id: 'a', name: 'A2', cron: '0 4 * * *', cmd: 'b.cmd' })
		).toThrow(/already exists/);
		upsertProjectJob(
			file,
			{ id: 'a', name: 'A2', cron: '0 4 * * *', cmd: 'b.cmd' },
			{ replace: true }
		);
		const cfg = parseProjectConfig(JSON.parse(readFileSync(file, 'utf8')) as unknown);
		expect(cfg.jobs).toHaveLength(1);
		expect(cfg.jobs[0]?.cmd).toBe('b.cmd');
	});

	it('remove deletes by id or name and returns null when absent', () => {
		writeFileSync(
			file,
			JSON.stringify({
				jobs: [
					{ id: 'a', name: 'Alpha', cron: '0 3 * * *', cmd: 'a.cmd' },
					{ id: 'b', name: 'Beta', cron: '0 4 * * *', cmd: 'b.cmd' }
				]
			})
		);
		expect(removeProjectJob(file, 'Alpha')?.id).toBe('a');
		expect(removeProjectJob(file, 'missing')).toBeNull();
		const cfg = parseProjectConfig(JSON.parse(readFileSync(file, 'utf8')) as unknown);
		expect(cfg.jobs.map((j) => j.id)).toEqual(['b']);
	});
});

describe('run series + sparkline (graph trends)', () => {
	it('sparkline scales values, honours fixed min/max, and marks nulls', () => {
		expect(sparkline([0, 5, 10], { min: 0, max: 10 })).toBe('▁▅█');
		expect(sparkline([null, 0.5, 1], { min: 0, max: 1 })).toBe('·▅█');
		expect(sparkline([7, 7])).toBe('▁▁');
		expect(sparkline([])).toBe('');
		expect(sparkline([undefined, null])).toBe('··');
	});

	it('getRunSeries hits /api/v1/stats with jobId/days/bucket and unwraps series', async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const series = {
			bucket: 'day',
			windowDays: 30,
			buckets: [
				{
					bucketStart: '2026-12-14T00:00:00.000Z',
					runCount: 2,
					successCount: 1,
					failureCount: 1,
					successRate: 0.5,
					avgDurationMs: 1200,
					maxDurationMs: 2000
				}
			]
		};
		const client = new QuartuClient({
			serverUrl: SERVER_URL,
			token: 'qt_x',
			fetchFn: fakeFetch(calls, {
				windowDays: 30,
				overview: {},
				perJob: {},
				series
			}) as unknown as typeof fetch
		});
		const res = await client.getRunSeries({ jobId: 'j1', days: 30, bucket: 'day' });
		expect(res.buckets[0]?.avgDurationMs).toBe(1200);
		expect(calls[0]?.url).toBe('https://q.example.com/api/v1/stats?days=30&jobId=j1&bucket=day');
	});

	it('getRunSeries falls back to an empty series on older servers', async () => {
		const calls: { url: string; init?: RequestInit }[] = [];
		const client = new QuartuClient({
			serverUrl: SERVER_URL,
			token: 'qt_x',
			fetchFn: fakeFetch(calls, {
				windowDays: 7,
				overview: {},
				perJob: {}
			}) as unknown as typeof fetch
		});
		const res = await client.getRunSeries({ days: 7, bucket: 'hour' });
		expect(res).toEqual({ bucket: 'hour', windowDays: 7, buckets: [] });
	});
});
