import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	computeRunSeries,
	scopeSeriesBucketsToData,
	seriesFromAggregateRows,
	type RunSeriesBucket
} from './run-series.ts';

const DAY_17 = '2026-11-17';
const DAY_18 = '2026-11-18';
const DEC_16_START = '2026-12-16T00:00:00.000Z';
const NOV_16_START = '2026-11-16T00:00:00.000Z';
const DEC_15_NOON = '2026-12-15T12:00:00.000Z';

/**
 * Run-series tests, run with Node's built-in runner (`npm test` at the repo
 * root — no extra deps; Node ≥ 23 strips types). Focus: series are scoped
 * to the data they have — leading/trailing empty buckets are dropped so
 * diagrams start at the first recorded run, not the window edge — while
 * gaps between recorded runs stay gap-filled.
 */

const NOW = new Date('2026-12-16T12:00:00.000Z');

function bucket(day: string, runCount = 0): RunSeriesBucket {
	return {
		bucketStart: `${day}T00:00:00.000Z`,
		runCount,
		successCount: 0,
		failureCount: 0,
		successRate: null,
		avgDurationMs: null,
		maxDurationMs: null
	};
}

function run(startedAt: string, durationMs = 1000, exitCode: number | null = 0) {
	return { startedAt, finishedAt: startedAt, exitCode, durationMs };
}

describe('scopeSeriesBucketsToData', () => {
	it('drops leading and trailing empty buckets, keeps interior gaps', () => {
		const buckets = [
			bucket(DAY_17),
			bucket(DAY_18),
			bucket('2026-11-19', 2),
			bucket('2026-11-20'),
			bucket('2026-11-21', 1),
			bucket('2026-11-22')
		];
		const scoped = scopeSeriesBucketsToData(buckets);
		assert.deepEqual(
			scoped.map((b) => b.bucketStart.slice(0, 10)),
			['2026-11-19', '2026-11-20', '2026-11-21']
		);
	});

	it('returns [] when nothing was recorded', () => {
		assert.deepEqual(scopeSeriesBucketsToData([bucket(DAY_17)]), []);
		assert.deepEqual(scopeSeriesBucketsToData([]), []);
	});

	it('keeps a single recorded bucket', () => {
		const scoped = scopeSeriesBucketsToData([bucket(DAY_17), bucket(DAY_18, 3)]);
		assert.equal(scoped.length, 1);
		assert.equal(scoped[0].bucketStart.startsWith(DAY_18), true);
	});
});

describe('computeRunSeries scoping', () => {
	it('scopes to the first recorded run instead of the full 30-day window', () => {
		const series = computeRunSeries([run('2026-12-16T09:00:00.000Z', 5000)], { now: NOW });
		assert.equal(series.windowDays, 30);
		assert.equal(series.buckets.length, 1);
		assert.equal(series.buckets[0].bucketStart, DEC_16_START);
		assert.equal(series.buckets[0].runCount, 1);
	});

	it('keeps gap-filled buckets between the first and last recorded runs', () => {
		const series = computeRunSeries(
			[run('2026-12-14T09:00:00.000Z'), run('2026-12-16T09:00:00.000Z')],
			{ now: NOW }
		);
		assert.deepEqual(
			series.buckets.map((b) => b.bucketStart.slice(0, 10)),
			['2026-12-14', '2026-12-15', '2026-12-16']
		);
		assert.equal(series.buckets[1].runCount, 0);
	});

	it('returns no buckets when no runs fall in the window', () => {
		assert.deepEqual(computeRunSeries([], { now: NOW }).buckets, []);
		assert.deepEqual(computeRunSeries([run('2026-10-01T09:00:00.000Z')], { now: NOW }).buckets, []);
	});

	it('keeps a run in the partial leading bucket of the trailing window', () => {
		const series = computeRunSeries([run('2026-11-16T18:00:00.000Z', 1234)], { now: NOW });
		assert.deepEqual(
			series.buckets.map((b) => b.bucketStart),
			[NOV_16_START]
		);
		assert.equal(series.buckets[0].runCount, 1);
		assert.equal(series.buckets[0].avgDurationMs, 1234);
	});

	it('keeps an hourly run between the exact cutoff and the previous bucket boundary', () => {
		const series = computeRunSeries([run('2026-12-15T12:45:00.000Z', 900)], {
			now: new Date('2026-12-16T12:30:00.000Z'),
			days: 1,
			bucket: 'hour'
		});
		assert.equal(series.buckets.length, 1);
		assert.equal(series.buckets[0].bucketStart, DEC_15_NOON);
		assert.equal(series.buckets[0].runCount, 1);
	});
});

describe('seriesFromAggregateRows scoping', () => {
	it('scopes SQL aggregate rows to the recorded range', () => {
		const series = seriesFromAggregateRows(
			[
				{
					bucket: DEC_16_START,
					run_count: 4,
					success_count: 3,
					failure_count: 1,
					exited_count: 4,
					avg_duration_ms: 2500.4,
					max_duration_ms: 9000
				}
			],
			{ now: NOW }
		);
		assert.equal(series.buckets.length, 1);
		assert.equal(series.buckets[0].bucketStart, DEC_16_START);
		assert.equal(series.buckets[0].runCount, 4);
		assert.equal(series.buckets[0].successRate, 0.75);
	});

	it('returns no buckets for empty aggregate rows', () => {
		assert.deepEqual(seriesFromAggregateRows([], { now: NOW }).buckets, []);
	});

	it('maps aggregate rows in the partial leading day and hour buckets', () => {
		const day = seriesFromAggregateRows(
			[
				{
					bucket: NOV_16_START,
					run_count: 2,
					success_count: 1,
					failure_count: 1,
					exited_count: 2,
					avg_duration_ms: 1200.4,
					max_duration_ms: 2000
				}
			],
			{ now: NOW }
		);
		assert.equal(day.buckets.length, 1);
		assert.equal(day.buckets[0].bucketStart, NOV_16_START);
		assert.equal(day.buckets[0].runCount, 2);
		assert.equal(day.buckets[0].successRate, 0.5);

		const hour = seriesFromAggregateRows(
			[
				{
					bucket: DEC_15_NOON,
					run_count: 1,
					success_count: 1,
					failure_count: 0,
					exited_count: 1,
					avg_duration_ms: 500,
					max_duration_ms: 500
				}
			],
			{ now: new Date('2026-12-16T12:30:00.000Z'), days: 1, bucket: 'hour' }
		);
		assert.equal(hour.buckets.length, 1);
		assert.equal(hour.buckets[0].bucketStart, DEC_15_NOON);
		assert.equal(hour.buckets[0].runCount, 1);
	});
});
