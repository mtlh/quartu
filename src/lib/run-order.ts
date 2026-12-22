import type { Run } from './types';

/**
 * Newest-first run ordering matching live SQL (`ORDER BY started_at DESC`).
 * Returns a new array; ties keep their relative order (stable sort) and
 * unparseable timestamps sort oldest.
 */
export function sortRunsNewestFirst<T extends Pick<Run, 'startedAt'>>(runs: readonly T[]): T[] {
	const time = (value: string): number => {
		const parsed = Date.parse(value);
		return Number.isNaN(parsed) ? 0 : parsed;
	};
	return [...runs].sort((a, b) => time(b.startedAt) - time(a.startedAt));
}

/**
 * A next run snapshot can only be trusted when it is strictly after the last
 * run. Native-scheduler snapshots go stale between syncs (especially one-shot
 * or repeating triggers whose next time is only refreshed on sync), and a
 * manual/late run can finish after that stored "next" instant. Treat such a
 * snapshot as unknown rather than displaying a next run before the last run.
 */
export function nextRunAtAfterLast(
	nextRunAt: string | null | undefined,
	lastRunAt: string | null | undefined
): string | null {
	if (!nextRunAt) return null;
	if (!lastRunAt) return nextRunAt;
	const next = Date.parse(nextRunAt);
	const last = Date.parse(lastRunAt);
	if (Number.isNaN(next) || Number.isNaN(last)) return nextRunAt;
	return next > last ? nextRunAt : null;
}
