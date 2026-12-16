import { DAY_MS } from './run-series.ts';
import type { Run, RunStats } from './types';

/**
 * Pure run-statistics shaping (the in-memory definitions the SQL aggregates
 * in db.ts feed the same shapes into). Kept free of D1/server imports so it
 * is unit-testable with Node's built-in runner; the `.ts` extension above is
 * required by that runner's ESM resolution (Vite accepts it too).
 */

export const STATS_WINDOW_DAYS = 30;

/** finishedAt − startedAt in ms; null when either bound is missing/unparseable/negative. */
export function runDurationMs(
	startedAt: string,
	finishedAt: string | null | undefined
): number | null {
	if (!finishedAt) return null;
	const start = new Date(startedAt).getTime();
	const finish = new Date(finishedAt).getTime();
	if (Number.isNaN(start) || Number.isNaN(finish) || finish < start) return null;
	return finish - start;
}

export function emptyRunStats(windowDays: number): RunStats {
	return {
		windowDays,
		runCount: 0,
		successCount: 0,
		failureCount: 0,
		successRate: null,
		avgDurationMs: null,
		maxDurationMs: null
	};
}

/**
 * Aggregate stats from in-memory runs (demo mode; the same definition the SQL
 * aggregates use): runs started within the trailing window, exit 0 = success,
 * any other recorded exit code = failure, duration from finished−started.
 */
export function computeRunStats(
	runs: Pick<Run, 'startedAt' | 'finishedAt' | 'exitCode' | 'durationMs'>[],
	windowDays: number = STATS_WINDOW_DAYS,
	now = new Date()
): RunStats {
	const stats = emptyRunStats(windowDays);
	const cutoff = now.getTime() - windowDays * DAY_MS;
	let durationSum = 0;
	let durationCount = 0;
	for (const r of runs) {
		const started = new Date(r.startedAt).getTime();
		if (Number.isNaN(started) || started < cutoff) continue;
		stats.runCount++;
		if (r.exitCode === 0) stats.successCount++;
		else if (r.exitCode !== null && r.exitCode !== undefined) stats.failureCount++;
		const duration = r.durationMs ?? runDurationMs(r.startedAt, r.finishedAt);
		if (duration !== null) {
			durationSum += duration;
			durationCount++;
			stats.maxDurationMs = Math.max(stats.maxDurationMs ?? 0, duration);
		}
	}
	const exited = stats.successCount + stats.failureCount;
	stats.successRate = exited > 0 ? stats.successCount / exited : null;
	stats.avgDurationMs = durationCount > 0 ? Math.round(durationSum / durationCount) : null;
	if (stats.maxDurationMs !== null) stats.maxDurationMs = Math.round(stats.maxDurationMs);
	return stats;
}

/** Map one SQL aggregate row (see getRunStats) onto RunStats. */
export function statsFromAggregateRow(
	row: Record<string, unknown> | null | undefined,
	windowDays: number
): RunStats {
	const stats = emptyRunStats(windowDays);
	if (!row) return stats;
	stats.runCount = Number(row['run_count'] ?? 0) || 0;
	stats.successCount = Number(row['success_count'] ?? 0) || 0;
	stats.failureCount = Number(row['failure_count'] ?? 0) || 0;
	const exited = Number(row['exited_count'] ?? stats.successCount + stats.failureCount) || 0;
	stats.successRate = exited > 0 ? stats.successCount / exited : null;
	const avg = row['avg_duration_ms'];
	const max = row['max_duration_ms'];
	stats.avgDurationMs = typeof avg === 'number' && Number.isFinite(avg) ? Math.round(avg) : null;
	stats.maxDurationMs = typeof max === 'number' && Number.isFinite(max) ? Math.round(max) : null;
	return stats;
}

/** Clamp a requested stats window to 1..3650 days (defaulting to 30). */
export function clampStatsDays(days: number | undefined): number {
	if (days === undefined || !Number.isFinite(days)) return STATS_WINDOW_DAYS;
	return Math.min(3650, Math.max(1, Math.floor(days)));
}
