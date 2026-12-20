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
