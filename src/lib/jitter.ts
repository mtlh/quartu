/**
 * Per-job schedule jitter: a random delay applied to scheduled fires only
 * (never manual runs). Values are whole seconds, 0 (disabled) through
 * {@link JITTER_MAX_SECONDS}.
 *
 * Local jobs sleep for a random delay before executing; cloud HTTP jobs use a
 * deterministic per-occurrence offset so the every-minute Worker can locate
 * the delayed fire minute without persisting extra state or double-firing.
 */

export const JITTER_DEFAULT_SECONDS = 0;
export const JITTER_MIN_SECONDS = 0;
/** Five minutes — long enough to spread daily loads without stalling jobs. */
export const JITTER_MAX_SECONDS = 300;

export function validateJitterSeconds(raw: unknown): { jitterSeconds: number } | { error: string } {
	if (raw === undefined || raw === null || raw === '') {
		return { jitterSeconds: JITTER_DEFAULT_SECONDS };
	}
	const value =
		typeof raw === 'number'
			? raw
			: typeof raw === 'string' && /^\d+$/.test(raw.trim())
				? Number(raw.trim())
				: null;
	if (value === null || !Number.isInteger(value)) {
		return {
			error: `Jitter must be a whole number of seconds between ${JITTER_MIN_SECONDS} and ${JITTER_MAX_SECONDS}.`
		};
	}
	if (value < JITTER_MIN_SECONDS || value > JITTER_MAX_SECONDS) {
		return {
			error: `Jitter must be between ${JITTER_MIN_SECONDS} and ${JITTER_MAX_SECONDS} seconds.`
		};
	}
	return { jitterSeconds: value };
}

/** Defensive normalisation for stored/legacy rows: invalid/absent degrades to 0. */
export function normalizeStoredJitterSeconds(raw: unknown): number {
	const value =
		typeof raw === 'number'
			? raw
			: typeof raw === 'string' && /^\d+$/.test(raw.trim())
				? Number(raw.trim())
				: null;
	if (value === null || !Number.isInteger(value)) return JITTER_DEFAULT_SECONDS;
	if (value < JITTER_MIN_SECONDS || value > JITTER_MAX_SECONDS) return JITTER_DEFAULT_SECONDS;
	return value;
}

/** FNV-1a 32-bit hash — stable across Workers invocations, no crypto needed. */
function hash32(input: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

/**
 * Stable pseudo-random offset in whole seconds [0, jitterSeconds] for one
 * scheduled occurrence. Seeding by job id + nominal fire instant gives every
 * occurrence an independent-looking delay while letting an every-minute
 * Worker compute the same target minute on every tick.
 */
export function jitterOffsetSeconds(
	seed: string,
	jitterSeconds: number = JITTER_DEFAULT_SECONDS
): number {
	const max = normalizeStoredJitterSeconds(jitterSeconds);
	if (max === 0) return 0;
	return hash32(seed) % (max + 1);
}

/** Local scheduled-run delay: random whole seconds in [0, jitterSeconds]. */
export function randomJitterDelayMs(
	jitterSeconds: number | null | undefined,
	random: () => number = Math.random
): number {
	const jitter = normalizeStoredJitterSeconds(jitterSeconds);
	if (jitter === 0) return 0;
	const r = Math.min(Math.max(random(), 0), 0.999999999);
	return Math.floor(r * (jitter + 1)) * 1000;
}
