import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	BoundedCapture,
	MAX_CAPTURE_CHARS,
	executeRun,
	jitterDelayMs,
	resolveRunJob,
	scheduledJitterDelayMs,
	truncateOutput
} from '../src/run.js';

const HEAD_MARKER = 'HEAD-MARKER';
const TAIL_MARKER = 'TAIL-MARKER';

describe('truncateOutput', () => {
	it('leaves short text alone', () => {
		expect(truncateOutput('hello')).toBe('hello');
	});
	it('truncates long text to at most 8000 chars with head and tail preserved', () => {
		const long = 'A'.repeat(5000) + 'B'.repeat(5000);
		const out = truncateOutput(long);
		expect(out.length).toBeLessThanOrEqual(8000);
		expect(out.startsWith('AAAA')).toBe(true);
		expect(out.endsWith('BBBB')).toBe(true);
		expect(out).toContain('[truncated]');
	});
});

describe('BoundedCapture', () => {
	it('keeps small output intact', () => {
		const c = new BoundedCapture();
		c.append('hello ');
		c.append('world');
		expect(c.toString()).toBe('hello world');
		expect(c.truncated).toBe(false);
	});

	it('caps retention at ~256KB while preserving head and tail', () => {
		const c = new BoundedCapture();
		c.append(HEAD_MARKER + 'A'.repeat(200_000));
		for (let i = 0; i < 10; i++) c.append('B'.repeat(50_000));
		c.append(TAIL_MARKER);
		expect(c.totalSeen).toBeGreaterThan(MAX_CAPTURE_CHARS);
		expect(c.length).toBeLessThanOrEqual(MAX_CAPTURE_CHARS);
		expect(c.toString().length).toBeLessThanOrEqual(MAX_CAPTURE_CHARS);
		expect(c.truncated).toBe(true);
		expect(c.toString().startsWith(HEAD_MARKER)).toBe(true);
		expect(c.toString().endsWith(TAIL_MARKER)).toBe(true);
		// Downstream 8000-char report truncation still works on retained text.
		const report = truncateOutput(c.toString());
		expect(report.length).toBeLessThanOrEqual(8000);
		expect(report.startsWith(HEAD_MARKER)).toBe(true);
		expect(report.endsWith(TAIL_MARKER)).toBe(true);
	});

	it('handles a single huge chunk', () => {
		const c = new BoundedCapture(1000);
		c.append('x'.repeat(5000) + 'end');
		expect(c.length).toBeLessThanOrEqual(1000);
		expect(c.toString().endsWith('end')).toBe(true);
	});
});

describe('scheduled jitter delay', () => {
	it('is zero when jitter is unset/0 and stays within the configured window', () => {
		expect(jitterDelayMs(undefined)).toBe(0);
		expect(jitterDelayMs(0)).toBe(0);
		expect(scheduledJitterDelayMs(30, () => 0)).toBe(0);
		expect(scheduledJitterDelayMs(30, () => 0.999999)).toBe(30_000);
		for (let i = 0; i <= 100; i++) {
			const delay = jitterDelayMs(30, () => i / 100);
			expect(delay).toBeGreaterThanOrEqual(0);
			expect(delay).toBeLessThanOrEqual(30_000);
			expect(delay % 1000).toBe(0);
		}
	});

	it('carries jitterSeconds from project jobs and state snapshots', () => {
		const project = resolveRunJob('a', {
			projectJobs: [
				{ id: 'a', name: 'A', cron: '0 3 * * *', cmd: 'x.exe', jitterSeconds: 30 },
				{ id: 'b', name: 'B', cron: '0 3 * * *', cmd: 'y.exe', jitter: 15 }
			]
		});
		expect(project?.jitterSeconds).toBe(30);
		expect(
			resolveRunJob('b', {
				projectJobs: [
					{ id: 'a', name: 'A', cron: '0 3 * * *', cmd: 'x.exe' },
					{ id: 'b', name: 'B', cron: '0 3 * * *', cmd: 'y.exe', jitter: 15 }
				]
			})?.jitterSeconds
		).toBe(15);
		const state = {
			version: 1 as const,
			machineId: null,
			syncedAt: null,
			serverUrl: null,
			jobs: {
				'\\Quartu\\s': {
					nativeId: '\\Quartu\\s',
					name: 's',
					cronExpr: '0 3 * * *',
					timezone: 'UTC',
					command: 'x.exe',
					enabled: true,
					source: 'imported' as const,
					target: 'local' as const,
					nextRunAt: null,
					lastStatus: null,
					jitterSeconds: 20
				}
			},
			jobIds: {}
		};
		expect(resolveRunJob('\\Quartu\\s', { state })?.jitterSeconds).toBe(20);
	});
});

describe('executeRun capture bound', () => {
	// executeRun spawns the command string via a shell on every platform
	// (cmd on Windows, /bin/sh -c on Linux/macOS), so this end-to-end
	// capture test runs on the dev host and on POSIX alike.
	it('bounds memory/report size for a >300KB-output job', async () => {
		const script = join(tmpdir(), `quartu-run-cap-${process.pid}.js`);
		writeFileSync(
			script,
			"process.stdout.write('A'.repeat(400000)); process.stdout.write('ENDMARKER');\n"
		);
		const result = await executeRun(
			{ id: 'loud', name: 'Loud', command: `node "${script}"` },
			{ timeoutMs: 30_000 }
		);
		expect(result.exitCode).toBe(0);
		expect(result.stdout.length).toBeLessThanOrEqual(8000);
		expect(result.stdout.startsWith('AAAA')).toBe(true);
		expect(result.stdout.endsWith('ENDMARKER')).toBe(true);
		expect(result.stdout).toContain('[truncated]');
	}, 30_000);
});
