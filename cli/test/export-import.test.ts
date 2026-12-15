import { describe, expect, it, vi } from 'vitest';
import type { CreateHttpJobInput } from '../src/client.js';
import {
	importExport,
	parseExportFile,
	planImport,
	serializeExport,
	type RegistryExportFile
} from '../src/registry-transfer.js';

const httpJob = {
	id: 'j-http',
	name: 'health-ping',
	target: 'http',
	machineId: null,
	machineName: null,
	source: 'manual',
	nativeId: null,
	cronExpr: '*/15 * * * *',
	timezone: 'UTC',
	enabled: true,
	tags: [],
	url: 'https://example.com/healthz',
	timeoutMs: 90_000,
	expectBodyPrefix: 'ok',
	headerNames: ['X-Cron-Secret']
};

const localJob = {
	id: 'j-local',
	name: 'nightly-backup',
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
	name: 'worker-cron',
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
		machines: [{ id: 'm1', name: 'my-pc', os: 'win32', cliVersion: '0.2.0', lastSeenAt: null, createdAt: '2026-01-01T00:00:00.000Z' }]
	};
}

describe('parseExportFile', () => {
	it('parses a versioned export and keeps header names only', () => {
		const parsed = parseExportFile(JSON.stringify(sampleExport()));
		expect(parsed.version).toBe(1);
		expect(parsed.jobs).toHaveLength(3);
		expect(parsed.jobs[0]?.headerNames).toEqual(['X-Cron-Secret']);
		expect(parsed.machines[0]?.name).toBe('my-pc');
	});

	it('defensively drops header VALUES from a hand-edited export', () => {
		const tampered = {
			...sampleExport(),
			jobs: [{ ...httpJob, headerNames: undefined, headers: { 'X-Cron-Secret': 's3cret-leak' } }]
		};
		const parsed = parseExportFile(JSON.stringify(tampered));
		expect(parsed.jobs[0]?.headerNames).toEqual(['X-Cron-Secret']);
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
				name: 'health-ping',
				url: 'https://example.com/healthz',
				cronExpr: '*/15 * * * *',
				timezone: 'UTC',
				enabled: true,
				timeoutMs: 90_000,
				expectBodyPrefix: 'ok'
			}
		]);
		expect(plan.skipped).toEqual([
			{
				name: 'nightly-backup',
				target: 'local',
				reason: expect.stringMatching(/local job/)
			},
			{
				name: 'worker-cron',
				target: 'cloud',
				reason: expect.stringMatching(/import-cloudflare/)
			}
		]);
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
		expect(first.created).toEqual(['health-ping']);
		expect(first.updated).toEqual([]);
		expect(first.skipped.map((s) => s.name)).toEqual(['nightly-backup', 'worker-cron']);
		expect(first.headerNamesOnly).toEqual(['health-ping']);
		expect(store.get('health-ping')).toMatchObject({
			name: 'health-ping',
			url: 'https://example.com/healthz',
			cronExpr: '*/15 * * * *',
			enabled: true
		});
		// Header values were never in the export, so none are sent on import.
		expect(JSON.stringify(store.get('health-ping'))).not.toContain('s3cret');

		// Re-importing the same file updates in place (no duplicate).
		const second = await importExport(client, reparsed);
		expect(second.created).toEqual([]);
		expect(second.updated).toEqual(['health-ping']);
		expect(store.size).toBe(1);
	});
});
