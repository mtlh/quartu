import { describe, expect, it, vi } from 'vitest';
import type { CreateHttpJobInput } from '../src/client.js';
import {
	importExport,
	parseExportFile,
	planImport,
	serializeExport,
	type RegistryExportFile
} from '../src/registry-transfer.js';

const HEALTH_PING = 'health-ping';
const EVERY_15_MIN = '*/15 * * * *';
const HEALTH_URL = 'https://example.com/healthz';
const CRON_SECRET_HEADER = 'X-Cron-Secret';
const NIGHTLY_BACKUP = 'nightly-backup';
const WORKER_CRON = 'worker-cron';

const httpJob = {
	id: 'j-http',
	name: HEALTH_PING,
	target: 'http',
	machineId: null,
	machineName: null,
	source: 'manual',
	nativeId: null,
	cronExpr: EVERY_15_MIN,
	timezone: 'UTC',
	enabled: true,
	tags: [],
	url: HEALTH_URL,
	timeoutMs: 90_000,
	expectBodyPrefix: 'ok',
	headerNames: [CRON_SECRET_HEADER],
	jitterSeconds: 45
};

const localJob = {
	id: 'j-local',
	name: NIGHTLY_BACKUP,
	target: 'local',
	machineId: 'm1',
	machineName: 'my-pc',
	source: 'imported',
	nativeId: '\\Quartu\\nightly-backup',
	cronExpr: '0 3 * * *',
	timezone: 'Europe/London',
	enabled: true,
	tags: ['backup'],
	commandFingerprint: 'f39cea0180f2a7188730db418207a0ca9e18df75008185fb7c1b9696a07df4a2'
};

const cloudJob = {
	id: 'j-cloud',
	name: WORKER_CRON,
	target: 'cloud',
	machineId: null,
	machineName: null,
	source: 'cloudflare',
	nativeId: 'worker:* * * * *',
	cronExpr: '* * * * *',
	timezone: 'UTC',
	enabled: true,
	tags: []
};

function sampleExport(): RegistryExportFile {
	return {
		version: 1,
		exportedAt: '2026-12-15T00:00:00.000Z',
		jobs: [httpJob, localJob, cloudJob],
		machines: [
			{
				id: 'm1',
				name: 'my-pc',
				os: 'win32',
				cliVersion: '0.2.0',
				lastSeenAt: null,
				createdAt: '2026-01-01T00:00:00.000Z'
			}
		]
	};
}

describe('parseExportFile', () => {
	it('parses a versioned export and keeps header names only', () => {
		const parsed = parseExportFile(JSON.stringify(sampleExport()));
		expect(parsed.version).toBe(1);
		expect(parsed.jobs).toHaveLength(3);
		expect(parsed.jobs[0]?.headerNames).toEqual([CRON_SECRET_HEADER]);
		expect(parsed.machines[0]?.name).toBe('my-pc');
	});

	it('defensively drops header VALUES from a hand-edited export', () => {
		const tampered = {
			...sampleExport(),
			jobs: [
				{
					...httpJob,
					headerNames: undefined,
					headers: { [CRON_SECRET_HEADER]: 's3cret-leak' }
				}
			]
		};
		const parsed = parseExportFile(JSON.stringify(tampered));
		expect(parsed.jobs[0]?.headerNames).toEqual([CRON_SECRET_HEADER]);
		expect(serializeExport(parsed)).not.toContain('s3cret-leak');
		expect(serializeExport(parsed)).not.toContain('"headers"');
	});

	it('rejects malformed JSON, missing jobs, and unsupported versions', () => {
		expect(() => parseExportFile('not json')).toThrow(/not valid JSON/);
		expect(() => parseExportFile(JSON.stringify({ version: 1 }))).toThrow(/jobs\[\]/);
		expect(() => parseExportFile(JSON.stringify({ ...sampleExport(), version: 99 }))).toThrow(
			/Unsupported export version/
		);
	});
});

describe('planImport', () => {
	it('plans HTTP jobs and honestly skips local/cloud rows', () => {
		const plan = planImport(sampleExport());
		expect(plan.httpJobs).toEqual([
			{
				name: HEALTH_PING,
				url: HEALTH_URL,
				cronExpr: EVERY_15_MIN,
				timezone: 'UTC',
				enabled: true,
				timeoutMs: 90_000,
				expectBodyPrefix: 'ok',
				jitterSeconds: 45
			}
		]);
		expect(plan.skipped).toHaveLength(2);
		expect(plan.skipped[0]).toMatchObject({ name: NIGHTLY_BACKUP, target: 'local' });
		expect(plan.skipped[0]?.reason).toMatch(/local job/);
		expect(plan.skipped[1]).toMatchObject({ name: WORKER_CRON, target: 'cloud' });
		expect(plan.skipped[1]?.reason).toMatch(/import-cloudflare/);
	});

	it('skips HTTP rows missing url/cronExpr instead of fabricating them', () => {
		const plan = planImport({
			...sampleExport(),
			jobs: [{ name: 'broken', target: 'http', cronExpr: null, url: null }]
		});
		expect(plan.httpJobs).toEqual([]);
		expect(plan.skipped[0]?.reason).toMatch(/missing url\/cronExpr/);
	});
});

describe('importExport round-trip (HTTP subset)', () => {
	it('export → parse → import recreates the HTTP job via upsert-by-name', async () => {
		// Fake server store with the real upsert-by-name semantics.
		const store = new Map<string, CreateHttpJobInput>();
		const client = {
			createHttpJob: vi.fn(async (input: CreateHttpJobInput) => {
				const existed = store.has(input.name);
				store.set(input.name, input);
				return {
					created: !existed,
					job: { id: `id-${input.name}`, name: input.name }
				} as never;
			})
		};

		// Serialize the sample export, parse it back (as the CLI import does),
		// then import into the empty store.
		const reparsed = parseExportFile(serializeExport(sampleExport()));
		const first = await importExport(client, reparsed);
		expect(first.created).toEqual([HEALTH_PING]);
		expect(first.updated).toEqual([]);
		expect(first.skipped.map((s) => s.name)).toEqual([NIGHTLY_BACKUP, WORKER_CRON]);
		expect(first.headerNamesOnly).toEqual([HEALTH_PING]);
		expect(store.get(HEALTH_PING)).toMatchObject({
			name: HEALTH_PING,
			url: HEALTH_URL,
			cronExpr: EVERY_15_MIN,
			enabled: true
		});
		// Header values were never in the export, so none are sent on import.
		expect(JSON.stringify(store.get(HEALTH_PING))).not.toContain('s3cret');

		// Re-importing the same file updates in place (no duplicate).
		const second = await importExport(client, reparsed);
		expect(second.created).toEqual([]);
		expect(second.updated).toEqual([HEALTH_PING]);
		expect(store.size).toBe(1);
	});
});
