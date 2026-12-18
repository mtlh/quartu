import { DAY_MS } from '../../../src/lib/run-series.ts';
import type { Env } from './env.ts';

export const RUN_RETENTION_DEFAULT_DAYS = 90;
export const RUN_RETENTION_BATCH_SIZE = 500;
export const RUN_RETENTION_MAX_BATCHES = 10;

/** Parse QUARTU_RUN_RETENTION_DAYS: unset/non-numeric/negative → default 90; 0 → disabled. */
export function parseRunRetentionDays(raw: string | undefined): number {
	if (raw === undefined || raw.trim() === '') return RUN_RETENTION_DEFAULT_DAYS;
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed < 0) return RUN_RETENTION_DEFAULT_DAYS;
	return Math.floor(parsed);
}

/**
 * Delete runs older than the retention window in bounded batches, never a
 * job's latest run: a run is only deletable when it is past the cutoff AND a
 * newer run exists for the same job (started_at, then id as tiebreak) — i.e.
 * it is not the latest run — so last-run/last-status context survives even
 * for long-dormant jobs. Returns the number deleted. SQL kept in one place
 * for review/testing.
 */
export async function pruneOldRuns(
	db: D1Database,
	retentionDays: number,
	now = new Date()
): Promise<number> {
	if (retentionDays <= 0) return 0;
	const cutoff = new Date(now.getTime() - retentionDays * DAY_MS).toISOString();
	let deleted = 0;
	for (let batch = 0; batch < RUN_RETENTION_MAX_BATCHES; batch++) {
		const res = await db
			.prepare(
				`DELETE FROM runs WHERE id IN (
					SELECT r.id FROM runs r
					WHERE r.started_at < ?
					  AND EXISTS (
						SELECT 1 FROM runs newer
						WHERE newer.job_id = r.job_id
						  AND (newer.started_at > r.started_at
						       OR (newer.started_at = r.started_at AND newer.id > r.id))
					  )
					LIMIT ?
				)`
			)
			.bind(cutoff, RUN_RETENTION_BATCH_SIZE)
			.run();
		const changes = Number(res.meta?.changes ?? 0);
		deleted += changes;
		if (changes < RUN_RETENTION_BATCH_SIZE) break;
	}
	if (deleted > 0) {
		// Secret-free system audit row (migration 0006); best-effort so a
		// missing audit table can never break firing due jobs.
		try {
			await db
				.prepare(
					'INSERT INTO audit_events (id, actor_kind, actor_ref, action, target_type, target_id, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
				)
				.bind(
					crypto.randomUUID(),
					'system',
					null,
					'runs.retention_pruned',
					'runs',
					null,
					`Deleted ${deleted} run(s) older than ${retentionDays} day(s)`,
					new Date().toISOString()
				)
				.run();
		} catch (err) {
			console.error('quartu-cron: retention audit insert failed:', err);
		}
	}
	return deleted;
}

/** Retention runs hourly (at :00 UTC of any tick that lands on the hour), not every minute. */
export async function maybePruneOldRuns(env: Env, now = new Date()): Promise<number> {
	if (now.getUTCMinutes() !== 0) return 0;
	try {
		return await pruneOldRuns(env.DB, parseRunRetentionDays(env.QUARTU_RUN_RETENTION_DAYS), now);
	} catch (err) {
		// Cleanup must never skip due jobs in the same tick.
		console.error('quartu-cron: run retention failed:', err);
		return 0;
	}
}
