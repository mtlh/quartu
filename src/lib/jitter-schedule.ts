import { cronMatches } from './cron-schedule.ts';
import { jitterOffsetSeconds, normalizeStoredJitterSeconds } from './jitter.ts';

export interface JitteredOccurrence {
	/** Nominal cron fire instant (UTC ms, whole minute). */
	nominalMs: number;
	/** Delayed fire instant after this occurrence's deterministic jitter. */
	fireMs: number;
	/** How long after `tickMs` the delayed fire should happen (0–59,999 ms). */
	delayMs: number;
}

/**
 * Find the scheduled occurrence (if any) whose jittered fire instant falls
 * inside the minute starting at `tickMs`. With no jitter this is exactly the
 * old cronMatches(tick) check. With jitter, nominal occurrences from the
 * preceding jitter window are checked so a delayed fire still runs exactly
 * once, in the minute that owns its delayed instant.
 */
export function findJitteredOccurrence(input: {
	jobId: string;
	cronExpr: string;
	timezone: string;
	jitterSeconds?: number | null;
	tickMs: number;
}): JitteredOccurrence | null {
	const tickMs = Math.floor(input.tickMs / 60_000) * 60_000;
	const jitter = normalizeStoredJitterSeconds(input.jitterSeconds);
	const maxBackMinutes = Math.floor(jitter / 60);
	for (let back = 0; back <= maxBackMinutes; back++) {
		const nominalMs = tickMs - back * 60_000;
		if (!cronMatches(input.cronExpr, new Date(nominalMs), input.timezone || 'UTC')) continue;
		const offsetSeconds = jitterOffsetSeconds(`${input.jobId}:${nominalMs}`, jitter);
		const fireMs = nominalMs + offsetSeconds * 1000;
		if (fireMs >= tickMs && fireMs < tickMs + 60_000) {
			return { nominalMs, fireMs, delayMs: fireMs - tickMs };
		}
	}
	return null;
}
