import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	clampStatsDays,
	computeRunStats,
	emptyRunStats,
	runDurationMs,
	statsFromAggregateRow
} from './run-stats.ts';

const NOW = new Date('2026-12-15T12:00:00Z');
const iso = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
const DAY = 86_400_000;

describe('runDurationMs', () => {
	it('computes finished − started', () => {
		assert.equal(runDurationMs('2026-12-15T12:00:00Z', '2026-12-15T12:00:01.500Z'), 1500);
		assert.equal(runDurationMs('2026-12-15T12:00:00Z', '2026-12-15T12:00:00Z'), 0);
	});

	it('returns null for missing, unparseable or negative spans', () => {
		assert.equal(runDurationMs('2026-12-15T12:00:00Z', null), null);
		assert.equal(runDurationMs('2026-12-15T12:00:00Z', undefined), null);
		assert.equal(runDurationMs('nope', '2026-12-15T12:00:00Z'), null);
		assert.equal(runDurationMs('2026-12-15T12:00:00Z', 'nope'), null);
		assert.equal(runDurationMs('2026-12-15T12:00:01Z', '2026-12-15T12:00:00Z'), null);
	});
});

describe('computeRunStats', () => {
	it('returns zeroes for no runs', () => {
		assert.deepEqual(computeRunStats([], 30, NOW), emptyRunStats(30));
	});

	it('counts successes, failures and exit-less runs, with duration aggregates', () => {
		const stats = computeRunStats(
			[
				{ startedAt: iso(1000), finishedAt: iso(0), exitCode: 0, durationMs: null },
				{ startedAt: iso(2000), finishedAt: null, exitCode: 1, durationMs: 2500 },
				{ startedAt: iso(3000), finishedAt: null, exitCode: null, durationMs: null }
			],
			30,
			NOW
		);
		assert.equal(stats.runCount, 3);
		assert.equal(stats.successCount, 1);
		assert.equal(stats.failureCount, 1);
		assert.equal(stats.successRate, 0.5);
		// durations: 1000 (from timestamps) and 2500 (from durationMs) -> avg 1750, max 2500
		assert.equal(stats.avgDurationMs, 1750);
		assert.equal(stats.maxDurationMs, 2500);
	});

	it('excludes runs started before the window cutoff, includes the boundary', () => {
		const stats = computeRunStats(
			[
				{ startedAt: iso(30 * DAY), finishedAt: null, exitCode: 0, durationMs: null },
				{ startedAt: iso(30 * DAY + 1), finishedAt: null, exitCode: 0, durationMs: null }
			],
			30,
			NOW
		);
		assert.equal(stats.runCount, 1);
	});

	it('skips unparseable start times and leaves the rate null when nothing exited', () => {
		const stats = computeRunStats(
			[{ startedAt: 'nope', finishedAt: null, exitCode: 0, durationMs: null }],
			7,
			NOW
		);
		assert.equal(stats.runCount, 0);
		assert.equal(stats.successRate, null);
		assert.equal(stats.windowDays, 7);
	});
});

describe('statsFromAggregateRow', () => {
	it('returns zeroes for a missing row', () => {
		assert.deepEqual(statsFromAggregateRow(null, 30), emptyRunStats(30));
		assert.deepEqual(statsFromAggregateRow(undefined, 30), emptyRunStats(30));
	});

	it('maps a full aggregate row, rounding durations', () => {
		const stats = statsFromAggregateRow(
			{
				run_count: 10,
				success_count: 8,
				failure_count: 1,
				exited_count: 9,
				avg_duration_ms: 1234.6,
				max_duration_ms: 9999.2
			},
			30
		);
		assert.equal(stats.runCount, 10);
		assert.equal(stats.successRate, 8 / 9);
		assert.equal(stats.avgDurationMs, 1235);
		assert.equal(stats.maxDurationMs, 9999);
	});

	it('falls back to success+failure when exited_count is absent, nulls non-finite durations', () => {
		const stats = statsFromAggregateRow(
			{
				run_count: 4,
				success_count: 1,
				failure_count: 1,
				avg_duration_ms: 'x',
				max_duration_ms: null
			},
			30
		);
		assert.equal(stats.successRate, 0.5);
		assert.equal(stats.avgDurationMs, null);
		assert.equal(stats.maxDurationMs, null);
	});
});

describe('clampStatsDays', () => {
	it('defaults and clamps', () => {
		assert.equal(clampStatsDays(undefined), 30);
		assert.equal(clampStatsDays(Number.NaN), 30);
		assert.equal(clampStatsDays(0), 1);
		assert.equal(clampStatsDays(30.9), 30);
		assert.equal(clampStatsDays(99_999), 3650);
	});
});
