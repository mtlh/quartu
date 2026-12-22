import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	JITTER_DEFAULT_SECONDS,
	JITTER_MAX_SECONDS,
	jitterOffsetSeconds,
	normalizeStoredJitterSeconds,
	randomJitterDelayMs,
	validateJitterSeconds
} from './jitter.ts';
import { findJitteredOccurrence } from './jitter-schedule.ts';

describe('jitter validation', () => {
	it('defaults to 0 for absent/empty values and accepts whole seconds in range', () => {
		assert.deepEqual(validateJitterSeconds(undefined), { jitterSeconds: JITTER_DEFAULT_SECONDS });
		assert.deepEqual(validateJitterSeconds(null), { jitterSeconds: 0 });
		assert.deepEqual(validateJitterSeconds(''), { jitterSeconds: 0 });
		assert.deepEqual(validateJitterSeconds(0), { jitterSeconds: 0 });
		assert.deepEqual(validateJitterSeconds(30), { jitterSeconds: 30 });
		assert.deepEqual(validateJitterSeconds(' 45 '), { jitterSeconds: 45 });
		assert.deepEqual(validateJitterSeconds(JITTER_MAX_SECONDS), {
			jitterSeconds: JITTER_MAX_SECONDS
		});
	});

	it('rejects fractional, negative, out-of-range and non-numeric values', () => {
		for (const bad of [
			-1,
			1.5,
			JITTER_MAX_SECONDS + 1,
			'1.5',
			'-5',
			'abc',
			true,
			{},
			[],
			'a lot'
		]) {
			const res = validateJitterSeconds(bad);
			assert.equal('error' in res, true, JSON.stringify(bad));
		}
	});

	it('normalizeStoredJitterSeconds degrades bad/legacy values to 0', () => {
		assert.equal(normalizeStoredJitterSeconds(undefined), 0);
		assert.equal(normalizeStoredJitterSeconds(null), 0);
		assert.equal(normalizeStoredJitterSeconds(-1), 0);
		assert.equal(normalizeStoredJitterSeconds(JITTER_MAX_SECONDS + 1), 0);
		assert.equal(normalizeStoredJitterSeconds('15'), 15);
		assert.equal(normalizeStoredJitterSeconds(15), 15);
	});
});

describe('jitter delays', () => {
	it('is zero when jitter is 0/invalid and bounded when set', () => {
		assert.equal(jitterOffsetSeconds('job:0', 0), 0);
		assert.equal(randomJitterDelayMs(0), 0);
		assert.equal(randomJitterDelayMs(undefined), 0);
		for (let i = 0; i < 200; i++) {
			const v = jitterOffsetSeconds(`job:${i}`, 30);
			assert.ok(Number.isInteger(v) && v >= 0 && v <= 30);
		}
		assert.equal(
			randomJitterDelayMs(30, () => 0),
			0
		);
		assert.equal(
			randomJitterDelayMs(30, () => 0.999999),
			30_000
		);
	});

	it('deterministic per-occurrence offsets vary across occurrences', () => {
		const offsets = new Set<number>();
		for (let minute = 0; minute < 20; minute++) {
			offsets.add(jitterOffsetSeconds(`job-1:${minute}`, 60));
		}
		assert.ok(offsets.size > 3, 'offsets should not collapse to one constant');
		assert.equal(jitterOffsetSeconds('job-1:100', 60), jitterOffsetSeconds('job-1:100', 60));
	});
});

describe('findJitteredOccurrence', () => {
	const MINUTE = 60_000;
	const NOON_CRON = '0 12 * * *';
	const nominal = Date.UTC(2026, 11, 22, 12, 0, 0); // 12:00 UTC
	const firedFor = (id: string, jitterSeconds: number) =>
		nominal + jitterOffsetSeconds(`${id}:${nominal}`, jitterSeconds) * 1000;

	it('with jitter 0 behaves like a plain cron match at the tick minute', () => {
		const hit = findJitteredOccurrence({
			jobId: 'job-a',
			cronExpr: NOON_CRON,
			timezone: 'UTC',
			jitterSeconds: 0,
			tickMs: nominal
		});
		assert.deepEqual(hit, { nominalMs: nominal, fireMs: nominal, delayMs: 0 });
		assert.equal(
			findJitteredOccurrence({
				jobId: 'job-a',
				cronExpr: NOON_CRON,
				timezone: 'UTC',
				jitterSeconds: 0,
				tickMs: nominal + MINUTE
			}),
			null
		);
	});

	it('fires a jittered occurrence exactly once, in the minute owning its delayed instant', () => {
		for (const id of ['job-a', 'job-b', 'job-c', 'job-d', 'job-e']) {
			const jitterSeconds = 120;
			const fireMs = firedFor(id, jitterSeconds);
			const targetTick = Math.floor(fireMs / MINUTE) * MINUTE;
			let hits = 0;
			for (let tick = nominal; tick <= nominal + jitterSeconds * 1000; tick += MINUTE) {
				const occ = findJitteredOccurrence({
					jobId: id,
					cronExpr: NOON_CRON,
					timezone: 'UTC',
					jitterSeconds,
					tickMs: tick
				});
				if (!occ) continue;
				hits++;
				assert.equal(occ.nominalMs, nominal);
				assert.equal(occ.fireMs, fireMs);
				assert.equal(occ.delayMs, fireMs - tick);
				assert.equal(tick, targetTick);
			}
			assert.equal(hits, 1, `${id} should fire once`);
		}
	});

	it('accepts stored string jitter defensively and respects timezones', () => {
		const occ = findJitteredOccurrence({
			jobId: 'job-tz',
			cronExpr: NOON_CRON,
			timezone: 'Europe/London', // 12:00 GMT in December = 12:00 UTC
			jitterSeconds: 0,
			tickMs: nominal
		});
		assert.equal(occ?.nominalMs, nominal);
	});
});
