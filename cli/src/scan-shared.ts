/**
 * Shared scan types/helpers for the Windows and POSIX native-scheduler
 * backends. Kept dependency-light (no child_process, no API client) so the
 * pure crontab parser can use them without pulling the schtasks scanner
 * graph into shared chunks.
 */

/**
 * Local-only scan result. Carries the plaintext `command` because local
 * execution (`quartu run`) needs it — it must never be put on the wire;
 * use {@link toSyncJob} for the metadata-only upload shape.
 */
export interface ScannedJob {
	nativeId: string;
	name: string;
	cronExpr: string | null;
	timezone: string;
	command: string;
	enabled: boolean;
	source: 'imported';
	target: 'local';
	nextRunAt: string | null;
	lastStatus: string | null;
	nativeSchedule: string;
	scheduleType: string;
	lastRunAt: string | null;
	lastResult: string | null;
	status: string;
	/** Optional local jitter (seconds) supplied by project config sync. */
	jitterSeconds?: number;
}

/**
 * A native scheduler's "Next Run Time" can lag behind its own "Last Run Time"
 * (e.g. a one-shot/repeating trigger that fired late or a manual run after the
 * snapshot). A next run before/equal to the last run is stale — drop it.
 */
export function nextRunAfterLast(
	nextRunAt: string | null,
	lastRunAt: string | null
): string | null {
	if (!nextRunAt) return null;
	if (!lastRunAt) return nextRunAt;
	const next = Date.parse(nextRunAt);
	const last = Date.parse(lastRunAt);
	if (Number.isNaN(next) || Number.isNaN(last)) return nextRunAt;
	return next > last ? nextRunAt : null;
}

export function localTimeZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
	} catch {
		return 'UTC';
	}
}

/**
 * Merge duplicate scan rows for one nativeId into a single job (schtasks
 * emits one row per trigger; a hand-duplicated crontab line behaves the
 * same way): cron is kept only when every row maps to the same expression,
 * otherwise cronExpr is null and all native schedules are preserved.
 */
export function mergeScannedJobs(jobs: ScannedJob[]): ScannedJob[] {
	const groups = new Map<string, ScannedJob[]>();
	for (const job of jobs) {
		const group = groups.get(job.nativeId);
		if (group) group.push(job);
		else groups.set(job.nativeId, [job]);
	}
	const merged: ScannedJob[] = [];
	for (const group of groups.values()) {
		const first = group[0];
		if (group.length === 1) {
			merged.push(first);
			continue;
		}
		let base = first;
		for (const job of group) {
			if (job.lastRunAt && (!base.lastRunAt || job.lastRunAt > base.lastRunAt)) base = job;
		}
		const sameCron = group.every((job) => job.cronExpr === first.cronExpr);
		const nextRuns = group
			.map((j) => j.nextRunAt)
			.filter((v): v is string => v !== null)
			.sort();
		const lastRuns = group
			.map((j) => j.lastRunAt)
			.filter((v): v is string => v !== null)
			.sort();
		const lastRunAt = lastRuns[lastRuns.length - 1] ?? null;
		const nextRunAt = nextRuns.find((v) => nextRunAfterLast(v, lastRunAt) !== null) ?? null;
		merged.push({
			...base,
			cronExpr: sameCron ? first.cronExpr : null,
			nativeSchedule: [...new Set(group.map((j) => j.nativeSchedule))].join(' | '),
			scheduleType: [...new Set(group.map((j) => j.scheduleType))].join(' | '),
			nextRunAt,
			lastRunAt
		});
	}
	return merged;
}
