import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	cronValidationError,
	isValidCron,
	isValidTimeZone,
	normalizeCronExpr,
	parseCron
} from './cron-parse.ts';
import { cronMatches, nextRuns, sameWallMinute } from './cron-schedule.ts';
import { CRON_INVALID, CRON_NORMALIZE_CASES, CRON_VALID } from './cron-cases.ts';

const MON_FRI_CRON = '0 9 * * MON-FRI';
const MON_JAN_5_0900 = '2026-01-05T09:00:00Z';
const MON_JAN_5_0000 = '2026-01-05T00:00:00Z';
const THU_JAN_1_0000 = '2026-01-01T00:00:00Z';
const MON_CRON = '0 9 ? * MON';
const NEAREST_WEEKDAY_CRON = '0 9 15W * *';
const CLAMPED_WEEKDAY_CRON = '0 9 31W * *';
const THIRD_FRIDAY_CRON = '0 9 * * 5#3';
const FEB_20_0900 = '2026-02-20T09:00:00Z';
const LAST_FRIDAY_CRON = '0 9 * * 5L';
const FEB_27_0900 = '2026-02-27T09:00:00Z';

/**
 * Web cron parser/matcher tests, run with Node's built-in runner
 * (`npm test` at the repo root - no extra deps; Node >= 23 strips types).
 * Validation/normalisation cases come from ./cron-cases.ts, shared with the
 * CLI suite (cli/test/cron.test.ts) against the same implementation.
 */

const VALID = CRON_VALID;
const INVALID = CRON_INVALID;

describe('extended cron validation', () => {
	it('accepts the extended dialect', () => {
		for (const expr of VALID) {
			assert.equal(isValidCron(expr), true, expr);
			assert.notEqual(parseCron(expr), null, expr);
			assert.equal(cronValidationError(expr), null, expr);
		}
	});

	it('rejects unsupported forms with a reason (never silently)', () => {
		for (const expr of INVALID) {
			assert.equal(isValidCron(expr), false, expr);
			assert.equal(parseCron(expr), null, expr);
			assert.notEqual(cronValidationError(expr), null, expr);
		}
	});

	it('rejects 6/7-field forms with the 1-minute-granularity rationale', () => {
		for (const expr of ['0 0 3 * * *', '0 0 0 3 * * *']) {
			assert.match(cronValidationError(expr) ?? '', /not supported/);
			assert.match(cronValidationError(expr) ?? '', /1-minute granularity/);
		}
	});

	it('names the supported aliases for unknown ones', () => {
		assert.match(cronValidationError('@reboot') ?? '', /@weekly/);
	});
});

describe('normalizeCronExpr', () => {
	it('normalises aliases, names and ? to numeric form', () => {
		const cases = CRON_NORMALIZE_CASES;
		for (const [expr, expected] of cases) {
			assert.equal(normalizeCronExpr(expr), expected, expr);
			assert.equal(isValidCron(expected), true, expected);
		}
	});

	it('returns null for invalid expressions', () => {
		for (const expr of INVALID) assert.equal(normalizeCronExpr(expr), null, expr);
	});
});

describe('cronMatches with names, aliases and ?', () => {
	const at = (iso: string) => new Date(iso);

	it('matches weekday names and ranges case-insensitively', () => {
		// 2026-01-02 is a Friday; 2026-01-05 is a Monday.
		assert.equal(cronMatches(MON_FRI_CRON, at('2026-01-02T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 * * mon-fri', at(MON_JAN_5_0900)), true);
		assert.equal(cronMatches(MON_FRI_CRON, at('2026-01-03T09:00:00Z')), false); // Saturday
	});

	it('matches month names and lists/steps of names', () => {
		assert.equal(cronMatches('0 9 * JAN *', at('2026-01-15T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 * JAN *', at('2026-02-15T09:00:00Z')), false);
		assert.equal(cronMatches('0 9 * JAN-JUN/2 *', at('2026-03-15T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 * JAN-JUN/2 *', at('2026-04-15T09:00:00Z')), false);
	});

	it('expands aliases to their numeric schedules', () => {
		assert.equal(cronMatches('@weekly', at('2026-01-04T00:00:00Z')), true); // Sunday
		assert.equal(cronMatches('@weekly', at(MON_JAN_5_0000)), false);
		assert.equal(cronMatches('@daily', at(MON_JAN_5_0000)), true);
		assert.equal(cronMatches('@midnight', at(MON_JAN_5_0000)), true);
		assert.equal(cronMatches('@hourly', at('2026-01-05T13:00:00Z')), true);
		assert.equal(cronMatches('@hourly', at('2026-01-05T13:01:00Z')), false);
		assert.equal(cronMatches('@monthly', at(THU_JAN_1_0000)), true);
		assert.equal(cronMatches('@yearly', at(THU_JAN_1_0000)), true);
		assert.equal(cronMatches('@annually', at(THU_JAN_1_0000)), true);
		assert.equal(cronMatches('@yearly', at('2026-02-01T00:00:00Z')), false);
	});

	it('treats ? as unrestricted in dom/dow (no OR surprise)', () => {
		assert.equal(cronMatches(MON_CRON, at(MON_JAN_5_0900)), true);
		assert.equal(cronMatches(MON_CRON, at('2026-01-12T09:00:00Z')), true);
		assert.equal(cronMatches(MON_CRON, at('2026-01-06T09:00:00Z')), false);
		assert.equal(cronMatches('0 9 15 * ?', at('2026-01-15T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 15 * ?', at('2026-01-16T09:00:00Z')), false);
		assert.equal(cronMatches('0 9 ? * ?', at('2026-01-16T09:00:00Z')), true);
	});
});

describe('cronMatches with L / W / # specials', () => {
	const at = (iso: string) => new Date(iso);

	it('L in dom is the last day of the month (incl. February)', () => {
		assert.equal(cronMatches('0 0 L * *', at('2026-01-31T00:00:00Z')), true);
		assert.equal(cronMatches('0 0 L * *', at('2026-01-30T00:00:00Z')), false);
		assert.equal(cronMatches('0 0 L * *', at('2026-02-28T00:00:00Z')), true); // 2026 not a leap year
		assert.equal(cronMatches('0 0 L * *', at('2028-02-29T00:00:00Z')), true); // leap year
	});

	it('W is the nearest weekday to the dom day, within the month', () => {
		// 2026-08-15 is a Saturday -> Friday the 14th.
		assert.equal(cronMatches(NEAREST_WEEKDAY_CRON, at('2026-08-14T09:00:00Z')), true);
		assert.equal(cronMatches(NEAREST_WEEKDAY_CRON, at('2026-08-15T09:00:00Z')), false);
		// 2026-08-01 is a Saturday -> Monday the 3rd (cannot go to July).
		assert.equal(cronMatches('0 9 1W * *', at('2026-08-03T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 1W * *', at('2026-08-01T09:00:00Z')), false);
		// 2026-05-31 is a Sunday -> Friday the 29th (cannot go to June).
		assert.equal(cronMatches(CLAMPED_WEEKDAY_CRON, at('2026-05-29T09:00:00Z')), true);
		assert.equal(cronMatches(CLAMPED_WEEKDAY_CRON, at('2026-05-31T09:00:00Z')), false);
		// 2026-04 has 30 days: 31W clamps to Thu the 30th.
		assert.equal(cronMatches(CLAMPED_WEEKDAY_CRON, at('2026-04-30T09:00:00Z')), true);
		// A weekday target is unchanged: 2026-09-15 is a Tuesday.
		assert.equal(cronMatches(NEAREST_WEEKDAY_CRON, at('2026-09-15T09:00:00Z')), true);
	});

	it('# is the n-th weekday of the month; xL is the last such weekday', () => {
		// Fridays in Feb 2026: 6, 13, 20, 27.
		assert.equal(cronMatches(THIRD_FRIDAY_CRON, at(FEB_20_0900)), true);
		assert.equal(cronMatches(THIRD_FRIDAY_CRON, at('2026-02-13T09:00:00Z')), false);
		assert.equal(cronMatches('0 9 * * FRI#3', at(FEB_20_0900)), true);
		assert.equal(cronMatches(LAST_FRIDAY_CRON, at(FEB_27_0900)), true);
		assert.equal(cronMatches(LAST_FRIDAY_CRON, at(FEB_20_0900)), false);
		assert.equal(cronMatches('0 9 * * FRIL', at(FEB_27_0900)), true);
	});

	it('specials interact with dom/dow OR semantics as restricted fields', () => {
		// Both restricted -> OR: last day of month OR Friday.
		assert.equal(cronMatches('0 9 L * 5', at('2026-01-31T09:00:00Z')), true); // Sat 31st (L)
		assert.equal(cronMatches('0 9 L * 5', at('2026-01-02T09:00:00Z')), true); // Friday
		assert.equal(cronMatches('0 9 L * 5', at(MON_JAN_5_0900)), false); // Monday, not last day
		// ? on the other side -> only the special decides.
		assert.equal(cronMatches('0 9 15W * ?', at('2026-08-14T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 ? * 5#3', at(FEB_20_0900)), true);
		assert.equal(cronMatches('0 9 ? * 5#3', at(FEB_27_0900)), false);
	});
});

describe('nextRuns with the extended dialect', () => {
	const from = (iso: string) => new Date(iso);

	it('previews aliases and named forms like their numeric equivalents', () => {
		const start = from(THU_JAN_1_0000);
		assert.deepEqual(nextRuns('@weekly', 'UTC', start, 2), nextRuns('0 0 * * 0', 'UTC', start, 2));
		assert.deepEqual(
			nextRuns(MON_FRI_CRON, 'UTC', start, 3),
			nextRuns('0 9 * * 1-5', 'UTC', start, 3)
		);
		assert.deepEqual(nextRuns('@weekly', 'UTC', start, 2), [
			'2026-01-04T00:00:00.000Z',
			'2026-01-11T00:00:00.000Z'
		]);
	});

	it('previews L, W and # schedules', () => {
		assert.deepEqual(nextRuns('0 0 L * *', 'UTC', from(THU_JAN_1_0000), 3), [
			'2026-01-31T00:00:00.000Z',
			'2026-02-28T00:00:00.000Z',
			'2026-03-31T00:00:00.000Z'
		]);
		assert.deepEqual(nextRuns(NEAREST_WEEKDAY_CRON, 'UTC', from('2026-08-01T00:00:00Z'), 2), [
			'2026-08-14T09:00:00.000Z',
			'2026-09-15T09:00:00.000Z'
		]);
		assert.deepEqual(nextRuns(THIRD_FRIDAY_CRON, 'UTC', from(THU_JAN_1_0000), 2), [
			'2026-01-16T09:00:00.000Z',
			'2026-02-20T09:00:00.000Z'
		]);
		assert.deepEqual(nextRuns(LAST_FRIDAY_CRON, 'UTC', from('2026-02-01T00:00:00Z'), 1), [
			'2026-02-27T09:00:00.000Z'
		]);
	});

	it('keeps timezone/DST behaviour for named schedules', () => {
		// Europe/London springs forward 2026-03-29: 09:00 local is 09:00Z before, 08:00Z after.
		assert.deepEqual(nextRuns(MON_FRI_CRON, 'Europe/London', from('2026-03-27T00:00:00Z'), 3), [
			'2026-03-27T09:00:00.000Z',
			'2026-03-30T08:00:00.000Z',
			'2026-03-31T08:00:00.000Z'
		]);
	});

	it('returns no runs for invalid expressions', () => {
		assert.deepEqual(nextRuns('0 0 3 * * *', 'UTC', from(THU_JAN_1_0000), 3), []);
		assert.deepEqual(nextRuns('@reboot', 'UTC', from(THU_JAN_1_0000), 3), []);
	});
});

describe('sameWallMinute + isValidTimeZone', () => {
	it('detects the repeated wall minute in a DST fall-back (America/New_York, 2026-11-01)', () => {
		// 01:30 occurs twice: 05:30Z (EDT) and 06:30Z (EST).
		const first = new Date('2026-11-01T05:30:00Z');
		const repeated = new Date('2026-11-01T06:30:00Z');
		const nextMinute = new Date('2026-11-01T06:31:00Z');
		assert.equal(sameWallMinute(first, repeated, 'America/New_York'), true);
		assert.equal(sameWallMinute(repeated, nextMinute, 'America/New_York'), false);
		assert.equal(sameWallMinute(first, repeated, 'UTC'), false);
	});

	it('returns false for an unknown timezone instead of throwing', () => {
		assert.equal(sameWallMinute(new Date(), new Date(), 'Mars/Olympus'), false);
	});

	it('isValidTimeZone accepts real zones and rejects bogus ones', () => {
		assert.equal(isValidTimeZone('UTC'), true);
		assert.equal(isValidTimeZone('Europe/London'), true);
		assert.equal(isValidTimeZone('Mars/Olympus'), false);
	});
});
