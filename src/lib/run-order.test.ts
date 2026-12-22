import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { demoRuns } from './demo.ts';
import { nextRunAtAfterLast, sortRunsNewestFirst } from './run-order.ts';
import { computeRunSeries } from './run-series.ts';
import { computeRunStats } from './run-stats.ts';

describe('sortRunsNewestFirst', () => {
	const tieStamp = '2026-12-20T10:00:00.000Z';

	it('orders runs newest-first without mutating the input', () => {
		const input = [
			{ id: 'old', startedAt: '2026-12-07T10:00:00.000Z' },
			{ id: 'new', startedAt: tieStamp },
			{ id: 'mid', startedAt: '2026-12-12T10:00:00.000Z' }
		];
		const sorted = sortRunsNewestFirst(input);
		assert.deepEqual(
			sorted.map((r) => r.id),
			['new', 'mid', 'old']
		);
		assert.deepEqual(
			input.map((r) => r.id),
			['old', 'new', 'mid']
		);
	});

	it('keeps tie order stable and sorts unparseable timestamps last', () => {
		const sorted = sortRunsNewestFirst([
			{ id: 'bad', startedAt: 'not-a-date' },
			{ id: 'a', startedAt: tieStamp },
			{ id: 'b', startedAt: tieStamp }
		]);
		assert.deepEqual(
			sorted.map((r) => r.id),
			['a', 'b', 'bad']
		);
	});

	it('leaves stats and series aggregates unchanged', () => {
		const unsorted = [
			{
				startedAt: '2026-12-19T09:00:00.000Z',
				finishedAt: '2026-12-19T09:01:00.000Z',
				exitCode: 0,
				durationMs: 60_000
			},
			{
				startedAt: '2026-12-20T09:00:00.000Z',
				finishedAt: '2026-12-20T09:00:30.000Z',
				exitCode: 1,
				durationMs: 30_000
			},
			{
				startedAt: '2026-12-18T09:00:00.000Z',
				finishedAt: '2026-12-18T09:02:00.000Z',
				exitCode: 0,
				durationMs: 120_000
			}
		];
		const sorted = sortRunsNewestFirst(unsorted);
		const now = new Date('2026-12-20T12:00:00.000Z');
		assert.deepEqual(computeRunStats(sorted, 30, now), computeRunStats(unsorted, 30, now));
		assert.deepEqual(
			computeRunSeries(sorted, { days: 30, now }),
			computeRunSeries(unsorted, { days: 30, now })
		);
	});
});

describe('nextRunAtAfterLast', () => {
	const lastRun = '2026-12-22T01:55:00.000Z';
	const earlier = '2026-12-22T01:25:00.000Z';
	const later = '2026-12-22T02:25:00.000Z';

	it('keeps a next run strictly after the last run', () => {
		assert.equal(nextRunAtAfterLast(later, lastRun), later);
	});

	it('drops a stale next run that is before or equal to the last run', () => {
		assert.equal(nextRunAtAfterLast(earlier, lastRun), null);
		assert.equal(nextRunAtAfterLast(lastRun, lastRun), null);
	});

	it('passes through missing/unparseable values unchanged', () => {
		assert.equal(nextRunAtAfterLast(null, lastRun), null);
		assert.equal(nextRunAtAfterLast(later, null), later);
		assert.equal(nextRunAtAfterLast(earlier, 'not-a-date'), earlier);
	});
});

describe('demo runs ordering', () => {
	it('is newest-first across all runs and per-job filters', () => {
		assert.ok(demoRuns.length > 0);
		for (let i = 1; i < demoRuns.length; i++) {
			assert.ok(
				Date.parse(demoRuns[i - 1].startedAt) >= Date.parse(demoRuns[i].startedAt),
				`demoRuns out of order at index ${i}`
			);
		}
		const backupRuns = demoRuns.filter((r) => r.jobId === 'demo-1');
		assert.deepEqual(
			backupRuns.slice(0, 2).map((r) => r.id),
			['demo-run-2', 'demo-run-backup-13']
		);
		assert.equal(backupRuns[1].startedAt, backupRuns[0].startedAt);
		assert.equal(backupRuns.at(-1)?.id, 'demo-run-backup-0');
	});
});
