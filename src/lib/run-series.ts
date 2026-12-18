import type { Run } from './types';

/**
 * Pure run time-series shaping (shared by the SQL path in db.ts, demo mode,
 * and the graph UI). A series is a continuous, gap-filled list of hourly or
 * daily buckets over a trailing window: each bucket carries the same
 * aggregates as the 30-day stats, so charts never have to re-derive them.
 * The returned buckets are scoped to the data: leading/trailing buckets
 * with no runs are dropped (gaps *between* recorded runs stay), so graphs
 * start at the first recorded run instead of the window edge.
 */

export type SeriesBucketSize = 'hour' | 'day';

export interface RunSeriesBucket {
	/** Bucket start as an ISO timestamp (UTC, aligned to the hour/day). */
	bucketStart: string;
	runCount: number;
	successCount: number;
	failureCount: number;
	/** successes / exited runs in the bucket; null when nothing exited. */
	successRate: number | null;
	avgDurationMs: number | null;
	maxDurationMs: number | null;
}

export interface RunSeries {
	bucket: SeriesBucketSize;
	windowDays: number;
	buckets: RunSeriesBucket[];
}

export interface RunSeriesOptions {
	days?: number;
	bucket?: SeriesBucketSize;
	now?: Date;
}

export const SERIES_DEFAULT_DAYS = 30;
export const SERIES_MAX_DAYS = 90;
export const SERIES_MAX_HOURLY_DAYS = 7;

export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;

export function seriesBucketMs(bucket: SeriesBucketSize): number {
	return bucket === 'hour' ? HOUR_MS : DAY_MS;
}

/** Hourly buckets for very short windows (≤2 days), daily otherwise. */
export function defaultSeriesBucket(days: number): SeriesBucketSize {
	return days <= 2 ? 'hour' : 'day';
}

/**
 * Normalise series parameters: bucket defaults by window length, days clamp
 * to 1..90 (daily) or 1..7 (hourly, so a graph stays readable/bounded).
 */
export function normalizeSeriesOptions(opts: RunSeriesOptions = {}): {
	days: number;
	bucket: SeriesBucketSize;
	now: Date;
} {
	const now = opts.now ?? new Date();
	let days =
		opts.days !== undefined && Number.isFinite(opts.days)
			? Math.floor(opts.days)
			: SERIES_DEFAULT_DAYS;
	const bucket = opts.bucket ?? defaultSeriesBucket(days);
	const max = bucket === 'hour' ? SERIES_MAX_HOURLY_DAYS : SERIES_MAX_DAYS;
	days = Math.min(max, Math.max(1, days));
	return { days, bucket, now };
}

/** Align a timestamp down to its bucket start (UTC). */
export function bucketStartOf(date: Date, bucket: SeriesBucketSize): Date {
	const d = new Date(date);
	if (bucket === 'hour') {
		d.setUTCMinutes(0, 0, 0);
	} else {
		d.setUTCHours(0, 0, 0, 0);
	}
	return d;
}

export function emptySeriesBucket(bucketStart: Date): RunSeriesBucket {
	return {
		bucketStart: bucketStart.toISOString(),
		runCount: 0,
		successCount: 0,
		failureCount: 0,
		successRate: null,
		avgDurationMs: null,
		maxDurationMs: null
	};
}

/**
 * Every bucket covering the trailing window, oldest first, gap-filled.
 * Includes the partial bucket at the window's leading edge so a run inside
 * the cutoff..bucket-start remainder is not silently dropped (SQL filters
 * runs by the exact cutoff, so the skeleton must cover that same range).
 */
export function emptySeriesBuckets(
	days: number,
	bucket: SeriesBucketSize,
	now = new Date()
): RunSeriesBucket[] {
	const step = seriesBucketMs(bucket);
	const last = bucketStartOf(now, bucket);
	const first = bucketStartOf(new Date(now.getTime() - days * DAY_MS), bucket);
	const out: RunSeriesBucket[] = [];
	for (let t = first.getTime(); t <= last.getTime(); t += step) {
		out.push(emptySeriesBucket(new Date(t)));
	}
	return out;
}

/**
 * Drop leading/trailing buckets that recorded no runs, keeping the
 * gap-filled buckets between the first and last recorded run. Returns []
 * when nothing was recorded, so diagrams scope to the data they have
 * rather than to the full queried window.
 */
export function scopeSeriesBucketsToData(buckets: RunSeriesBucket[]): RunSeriesBucket[] {
	const first = buckets.findIndex((b) => b.runCount > 0);
	if (first < 0) return [];
	let last = buckets.length - 1;
	while (last > first && buckets[last]!.runCount === 0) last--;
	return buckets.slice(first, last + 1);
}

/**
 * Aggregate in-memory runs into a gap-filled series (demo mode; the SQL path
 * feeds equivalent aggregate rows through seriesFromAggregateRows).
 */
export function computeRunSeries(
	runs: Pick<Run, 'startedAt' | 'finishedAt' | 'exitCode' | 'durationMs'>[],
	opts: RunSeriesOptions = {}
): RunSeries {
	const { days, bucket, now } = normalizeSeriesOptions(opts);
	const buckets = emptySeriesBuckets(days, bucket, now);
	const byKey = new Map(buckets.map((b) => [b.bucketStart, b]));
	const durationSum = new Map<string, number>();
	const durationCount = new Map<string, number>();
	const cutoff = now.getTime() - days * DAY_MS;
	for (const r of runs) {
		const started = new Date(r.startedAt);
		if (Number.isNaN(started.getTime()) || started.getTime() < cutoff) continue;
		const key = bucketStartOf(started, bucket).toISOString();
		const b = byKey.get(key);
		if (!b) continue;
		b.runCount++;
		if (r.exitCode === 0) b.successCount++;
		else if (r.exitCode !== null && r.exitCode !== undefined) b.failureCount++;
		const duration =
			r.durationMs ?? (r.finishedAt ? new Date(r.finishedAt).getTime() - started.getTime() : null);
		if (duration !== null && duration !== undefined && Number.isFinite(duration) && duration >= 0) {
			durationSum.set(key, (durationSum.get(key) ?? 0) + duration);
			durationCount.set(key, (durationCount.get(key) ?? 0) + 1);
			b.maxDurationMs = Math.max(b.maxDurationMs ?? 0, Math.round(duration));
		}
	}
	for (const b of buckets) {
		const exited = b.successCount + b.failureCount;
		b.successRate = exited > 0 ? b.successCount / exited : null;
		const count = durationCount.get(b.bucketStart) ?? 0;
		b.avgDurationMs = count > 0 ? Math.round((durationSum.get(b.bucketStart) ?? 0) / count) : null;
	}
	return { bucket, windowDays: days, buckets: scopeSeriesBucketsToData(buckets) };
}

/** One SQL aggregate row from getRunSeries (see db.ts), keyed by bucket start. */
export interface RunSeriesAggregateRow {
	bucket: string;
	run_count?: number | null;
	success_count?: number | null;
	failure_count?: number | null;
	exited_count?: number | null;
	avg_duration_ms?: number | null;
	max_duration_ms?: number | null;
}

/** Overlay SQL aggregate rows onto the gap-filled bucket skeleton. */
export function seriesFromAggregateRows(
	rows: RunSeriesAggregateRow[],
	opts: RunSeriesOptions = {}
): RunSeries {
	const { days, bucket, now } = normalizeSeriesOptions(opts);
	const buckets = emptySeriesBuckets(days, bucket, now);
	const byKey = new Map(buckets.map((b) => [b.bucketStart, b]));
	for (const row of rows) {
		const key = new Date(row.bucket).toISOString();
		const b = byKey.get(key);
		if (!b) continue;
		b.runCount = Number(row.run_count ?? 0) || 0;
		b.successCount = Number(row.success_count ?? 0) || 0;
		b.failureCount = Number(row.failure_count ?? 0) || 0;
		const exited = Number(row.exited_count ?? b.successCount + b.failureCount) || 0;
		b.successRate = exited > 0 ? b.successCount / exited : null;
		b.avgDurationMs =
			typeof row.avg_duration_ms === 'number' && Number.isFinite(row.avg_duration_ms)
				? Math.round(row.avg_duration_ms)
				: null;
		b.maxDurationMs =
			typeof row.max_duration_ms === 'number' && Number.isFinite(row.max_duration_ms)
				? Math.round(row.max_duration_ms)
				: null;
	}
	return { bucket, windowDays: days, buckets: scopeSeriesBucketsToData(buckets) };
}
