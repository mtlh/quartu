import { describe, expect, it, vi } from 'vitest';
import { stringifyValue } from '../../src/lib/text.js';
import { commandFingerprint, QuartuClient } from '../src/client.js';
import { toSyncJob, type ScannedJob } from '../src/scan-windows.js';
import { diffJobs, snapshotState, type StateJobSnapshot } from '../src/state.js';

const DEPLOY_NATIVE_ID = '\\Quartu\\Deploy';

const SECRET_CMD = 'C:\\tools\\deploy.exe --token sup3r-s3cret --env prod';

function scanned(over: Partial<ScannedJob> = {}): ScannedJob {
	return {
		nativeId: DEPLOY_NATIVE_ID,
		name: 'Deploy',
		cronExpr: '0 3 * * *',
		timezone: 'UTC',
		command: SECRET_CMD,
		enabled: true,
		source: 'imported',
		target: 'local',
		nextRunAt: null,
		lastStatus: null,
		nativeSchedule: 'Daily',
		scheduleType: 'Daily',
		lastRunAt: null,
		lastResult: null,
		status: 'Ready',
		...over
	};
}

describe('metadata-only sync (privacy)', () => {
	it('commandFingerprint is the SHA-256 of the command', () => {
		expect(commandFingerprint('test')).toBe(
			'9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08'
		);
		expect(commandFingerprint(SECRET_CMD)).toMatch(/^[0-9a-f]{64}$/);
		expect(commandFingerprint(SECRET_CMD)).not.toBe(commandFingerprint(SECRET_CMD + ' '));
	});

	it('toSyncJob never puts the plaintext command on the wire', () => {
		const wire = toSyncJob(scanned());
		expect('command' in wire).toBe(false);
		expect(wire.commandFingerprint).toBe(commandFingerprint(SECRET_CMD));
		expect(JSON.stringify(wire)).not.toContain('sup3r-s3cret');
		expect(JSON.stringify(wire)).not.toContain('deploy.exe');
	});

	it('sync + run-report request bodies contain no command or output', async () => {
		const bodies: string[] = [];
		const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
			bodies.push(stringifyValue(init?.body ?? ''));
			return new Response(
				JSON.stringify({ machineId: 'm1', accepted: 1, jobIds: {}, runId: 'r1' }),
				{ status: 200 }
			);
		});
		const client = new QuartuClient({
			serverUrl: 'https://quartu.example.com',
			token: 'qt_test',
			fetchFn: fetchFn as unknown as typeof fetch
		});

		await client.sync({
			machine: { name: 'my-pc', os: 'win32 x64', cliVersion: '0.1.0' },
			jobs: [toSyncJob(scanned())]
		});
		await client.postRun({
			nativeId: DEPLOY_NATIVE_ID,
			exitCode: 0,
			startedAt: '2026-01-01T00:00:00.000Z',
			finishedAt: '2026-01-01T00:00:01.000Z',
			trigger: 'manual'
		});

		const sent = bodies.join('\n');
		expect(sent).not.toContain('sup3r-s3cret');
		expect(sent).not.toContain('deploy.exe');
		expect(sent).not.toContain('stdout');
		expect(sent).not.toContain('stderr');
		expect(sent).toContain(commandFingerprint(SECRET_CMD));
	});

	it('diff treats legacy command-only state as unchanged vs fingerprint sync', () => {
		const legacy: StateJobSnapshot = {
			...toSyncJob(scanned()),
			commandFingerprint: null,
			command: SECRET_CMD
		};
		const prev = snapshotState([legacy], {});
		const next: StateJobSnapshot[] = [{ ...toSyncJob(scanned()), command: SECRET_CMD }];
		expect(diffJobs(prev, next).unchanged).toBe(1);

		const changed: StateJobSnapshot[] = [
			{ ...toSyncJob(scanned({ command: SECRET_CMD + ' --v2' })), command: SECRET_CMD + ' --v2' }
		];
		expect(diffJobs(prev, changed).changed).toEqual([DEPLOY_NATIVE_ID]);
	});
});
