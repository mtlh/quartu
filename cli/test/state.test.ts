import { describe, expect, it } from 'vitest';
import type { ScannedJob } from '../src/scan-windows.js';
import { diffJobs, snapshotState } from '../src/state.js';

function job(over: Partial<ScannedJob>): ScannedJob {
	return {
		nativeId: '\\A',
		name: 'A',
		cronExpr: '0 3 * * *',
		timezone: 'UTC',
		command: 'a.exe',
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

describe('diffJobs', () => {
	it('reports added/changed/removed/unchanged', () => {
		const prev = snapshotState(
			[
				job({ nativeId: '\\A' }),
				job({ nativeId: '\\B', name: 'B', command: 'b.exe' }),
				job({ nativeId: '\\C', name: 'C' })
			],
			{}
		);
		const next = [
			job({ nativeId: '\\A' }), // unchanged
			job({ nativeId: '\\B', name: 'B', command: 'b2.exe' }), // changed
			job({ nativeId: '\\D', name: 'D' }) // added
		];
		const diff = diffJobs(prev, next);
		expect(diff.added).toEqual(['\\D']);
		expect(diff.changed).toEqual(['\\B']);
		expect(diff.removed).toEqual(['\\C']);
		expect(diff.unchanged).toBe(1);
	});

	it('treats null prev as all-added', () => {
		const diff = diffJobs(null, [job({})]);
		expect(diff.added).toEqual(['\\A']);
		expect(diff.removed).toEqual([]);
	});

	it('ignores nextRunAt jitter', () => {
		const prev = snapshotState([job({ nextRunAt: '2026-01-01T00:00:00.000Z' })], {});
		const diff = diffJobs(prev, [job({ nextRunAt: '2026-01-02T00:00:00.000Z' })]);
		expect(diff.changed).toEqual([]);
		expect(diff.unchanged).toBe(1);
	});

	it('detects a jitterSeconds change', () => {
		const prev = snapshotState([job({})], {});
		const diff = diffJobs(prev, [job({ jitterSeconds: 30 })]);
		expect(diff.changed).toEqual(['\\A']);
	});
});
