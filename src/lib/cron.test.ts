import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	cronMatches,
	cronValidationError,
	isValidCron,
	nextRuns,
	normalizeCronExpr,
	parseCron
} from './cron.ts';

/**
 * Web cron parser/matcher tests, run with Node's built-in runner
 * (`npm test` at the repo root — no extra deps; Node ≥ 23 strips types).
 * The VALID/INVALID tables mirror cli/test/cron.test.ts for the CLI copy:
 * the two parsers must stay in parity, so keep the tables in sync.
 */

const VALID = [
	// numeric base dialect
	'* * * * *',
	'*/15 * * * *',
	'0 3 * * *',
	'0 9 1,15 * 1-5',
	'30 4 29 2 *',
	'5/15 * * * *',
	// names anywhere a number is allowed (month / day-of-week)
	'0 9 * JAN *',
	'0 9 * jan *',
	'0 9 * JAN-MAR *',
	'0 9 * jan-Jun/2 *',
	'0 9 * JAN,DEC *',
	'0 9 * * MON',
	'0 9 * * mon-fri',
	'0 9 * * MON,WED,FRI',
	'0 9 * * MON-FRI/2',
	'0 9 * * 1-FRI',
	'0 9 * * SUN-SAT',
	'0 9 * * 5-7',
	'0 9 * JAN MON',
	// aliases
	'@yearly',
	'@annually',
	'@monthly',
	'@weekly',
	'@daily',
	'@midnight',
	'@hourly',
	'@WEEKLY',
	// ? wildcard in dom/dow
	'0 9 ? * *',
	'0 9 * * ?',
	'0 9 ? * MON',
	'0 9 15 * ?',
	'0 9 ? * ?',
	// L / W / # specials (whole field only)
	'0 9 L * *',
	'0 9 l * *',
	'0 9 15W * *',
	'0 9 1W * *',
	'0 9 31W * *',
	'0 9 * * 5L',
	'0 9 * * FRIL',
	'0 9 * * 7L',
	'0 9 * * 5#3',
	'0 9 * * FRI#3',
	'0 9 * * mon#1',
	'0 9 L * 5'
];

const INVALID = [
	// field counts, incl. the explicitly rejected seconds/year forms
	'',
	'0 3 * *',
	'0 0 3 * * *',
	'0 0 0 3 * * *',
	'0 0 0 3 * * * *',
	// out of range / malformed base forms
	'61 * * * *',
	'* 24 * * *',
	'* * 0 * *',
	'* * * 13 *',
	'* * * * 8',
	'*/0 * * * *',
	'5-1 * * * *',
	'0 9 1,,15 * *',
	'0 9 * * MON-',
	// names in the wrong field / unknown / full-length
	'JAN * * * *',
	'0 JAN * * *',
	'0 9 * MON *',
	'0 9 * * JAN',
	'0 9 * JANUARY *',
	'0 9 * * MONDAY',
	'0 9 * FOO *',
	'0 9 * * FUNDAY',
	'0 9 * * FRI-MON',
	'0 9 * DEC-JAN *',
	'0 9 * JAN/0 *',
	// aliases
	'@reboot',
	'@every',
	'@daily extra',
	'@biweekly',
	// ? misuse
	'? * * * *',
	'0 ? * * *',
	'0 9 * ? *',
	'0 9 ?,15 * *',
	'0 9 15,? * *',
	'0 9 ?/2 * *',
	'0 9 * * 1-?',
	// L/W/# misuse or unsupported forms
	'0 9 L-3 * *',
	'0 9 LW * *',
	'0 9 L,15 * *',
	'0 9 15,L * *',
	'0 9 L/2 * *',
	'0 9 15W,16 * *',
	'0 9 W * *',
	'0 9 0W * *',
	'0 9 32W * *',
	'0 L * * *',
	'0 9 * L *',
	'0 9 * * L',
	'0 9 * * 8L',
	'0 9 * * 5#0',
	'0 9 * * 5#6',
	'0 9 * * 8#2',
	'0 9 * * 5#3,1',
	'0 9 * * 1,5#3',
	'0 9 * * 5L,6L',
	'0 9 * * #3',
	'0 9 5#3 * *',
	'0 9 5L * *'
];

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
		const cases: Array<[string, string]> = [
			['@weekly', '0 0 * * 0'],
			['@hourly', '0 * * * *'],
			['@daily', '0 0 * * *'],
			['@monthly', '0 0 1 * *'],
			['@yearly', '0 0 1 1 *'],
			['0 9 ? * MON-FRI', '0 9 * * 1-5'],
			['0 9 15 * ?', '0 9 15 * *'],
			['0 9 * JAN-MAR/2 MON,WED', '0 9 * 1-3/2 1,3'],
			['0 9 15W * ?', '0 9 15W * *'],
			['0 9 * * FRIL', '0 9 * * 5L'],
			['0 9 * * FRI#3', '0 9 * * 5#3'],
			['0 9 * jan mon', '0 9 * 1 1'],
			['*/15 * * * *', '*/15 * * * *']
		];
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
		assert.equal(cronMatches('0 9 * * MON-FRI', at('2026-01-02T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 * * mon-fri', at('2026-01-05T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 * * MON-FRI', at('2026-01-03T09:00:00Z')), false); // Saturday
	});

	it('matches month names and lists/steps of names', () => {
		assert.equal(cronMatches('0 9 * JAN *', at('2026-01-15T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 * JAN *', at('2026-02-15T09:00:00Z')), false);
		assert.equal(cronMatches('0 9 * JAN-JUN/2 *', at('2026-03-15T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 * JAN-JUN/2 *', at('2026-04-15T09:00:00Z')), false);
	});

	it('expands aliases to their numeric schedules', () => {
		assert.equal(cronMatches('@weekly', at('2026-01-04T00:00:00Z')), true); // Sunday
		assert.equal(cronMatches('@weekly', at('2026-01-05T00:00:00Z')), false);
		assert.equal(cronMatches('@daily', at('2026-01-05T00:00:00Z')), true);
		assert.equal(cronMatches('@midnight', at('2026-01-05T00:00:00Z')), true);
		assert.equal(cronMatches('@hourly', at('2026-01-05T13:00:00Z')), true);
		assert.equal(cronMatches('@hourly', at('2026-01-05T13:01:00Z')), false);
		assert.equal(cronMatches('@monthly', at('2026-01-01T00:00:00Z')), true);
		assert.equal(cronMatches('@yearly', at('2026-01-01T00:00:00Z')), true);
		assert.equal(cronMatches('@annually', at('2026-01-01T00:00:00Z')), true);
		assert.equal(cronMatches('@yearly', at('2026-02-01T00:00:00Z')), false);
	});

	it('treats ? as unrestricted in dom/dow (no OR surprise)', () => {
		assert.equal(cronMatches('0 9 ? * MON', at('2026-01-05T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 ? * MON', at('2026-01-12T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 ? * MON', at('2026-01-06T09:00:00Z')), false);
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
		assert.equal(cronMatches('0 9 15W * *', at('2026-08-14T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 15W * *', at('2026-08-15T09:00:00Z')), false);
		// 2026-08-01 is a Saturday -> Monday the 3rd (cannot go to July).
		assert.equal(cronMatches('0 9 1W * *', at('2026-08-03T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 1W * *', at('2026-08-01T09:00:00Z')), false);
		// 2026-05-31 is a Sunday -> Friday the 29th (cannot go to June).
		assert.equal(cronMatches('0 9 31W * *', at('2026-05-29T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 31W * *', at('2026-05-31T09:00:00Z')), false);
		// 2026-04 has 30 days: 31W clamps to Thu the 30th.
		assert.equal(cronMatches('0 9 31W * *', at('2026-04-30T09:00:00Z')), true);
		// A weekday target is unchanged: 2026-09-15 is a Tuesday.
		assert.equal(cronMatches('0 9 15W * *', at('2026-09-15T09:00:00Z')), true);
	});

	it('# is the n-th weekday of the month; xL is the last such weekday', () => {
		// Fridays in Feb 2026: 6, 13, 20, 27.
		assert.equal(cronMatches('0 9 * * 5#3', at('2026-02-20T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 * * 5#3', at('2026-02-13T09:00:00Z')), false);
		assert.equal(cronMatches('0 9 * * FRI#3', at('2026-02-20T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 * * 5L', at('2026-02-27T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 * * 5L', at('2026-02-20T09:00:00Z')), false);
		assert.equal(cronMatches('0 9 * * FRIL', at('2026-02-27T09:00:00Z')), true);
	});

	it('specials interact with dom/dow OR semantics as restricted fields', () => {
		// Both restricted -> OR: last day of month OR Friday.
		assert.equal(cronMatches('0 9 L * 5', at('2026-01-31T09:00:00Z')), true); // Sat 31st (L)
		assert.equal(cronMatches('0 9 L * 5', at('2026-01-02T09:00:00Z')), true); // Friday
		assert.equal(cronMatches('0 9 L * 5', at('2026-01-05T09:00:00Z')), false); // Monday, not last day
		// ? on the other side -> only the special decides.
		assert.equal(cronMatches('0 9 15W * ?', at('2026-08-14T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 ? * 5#3', at('2026-02-20T09:00:00Z')), true);
		assert.equal(cronMatches('0 9 ? * 5#3', at('2026-02-27T09:00:00Z')), false);
	});
});

describe('nextRuns with the extended dialect', () => {
	const from = (iso: string) => new Date(iso);

	it('previews aliases and named forms like their numeric equivalents', () => {
		const start = from('2026-01-01T00:00:00Z');
		assert.deepEqual(nextRuns('@weekly', 'UTC', start, 2), nextRuns('0 0 * * 0', 'UTC', start, 2));
		assert.deepEqual(
			nextRuns('0 9 * * MON-FRI', 'UTC', start, 3),
			nextRuns('0 9 * * 1-5', 'UTC', start, 3)
		);
		assert.deepEqual(nextRuns('@weekly', 'UTC', start, 2), [
			'2026-01-04T00:00:00.000Z',
			'2026-01-11T00:00:00.000Z'
		]);
	});

	it('previews L, W and # schedules', () => {
		assert.deepEqual(nextRuns('0 0 L * *', 'UTC', from('2026-01-01T00:00:00Z'), 3), [
			'2026-01-31T00:00:00.000Z',
			'2026-02-28T00:00:00.000Z',
			'2026-03-31T00:00:00.000Z'
		]);
		assert.deepEqual(nextRuns('0 9 15W * *', 'UTC', from('2026-08-01T00:00:00Z'), 2), [
			'2026-08-14T09:00:00.000Z',
			'2026-09-15T09:00:00.000Z'
		]);
		assert.deepEqual(nextRuns('0 9 * * 5#3', 'UTC', from('2026-01-01T00:00:00Z'), 2), [
			'2026-01-16T09:00:00.000Z',
			'2026-02-20T09:00:00.000Z'
		]);
		assert.deepEqual(nextRuns('0 9 * * 5L', 'UTC', from('2026-02-01T00:00:00Z'), 1), [
			'2026-02-27T09:00:00.000Z'
		]);
	});

	it('keeps timezone/DST behaviour for named schedules', () => {
		// Europe/London springs forward 2026-03-29: 09:00 local is 09:00Z before, 08:00Z after.
		assert.deepEqual(
			nextRuns('0 9 * * MON-FRI', 'Europe/London', from('2026-03-27T00:00:00Z'), 3),
			['2026-03-27T09:00:00.000Z', '2026-03-30T08:00:00.000Z', '2026-03-31T08:00:00.000Z']
		);
	});

	it('returns no runs for invalid expressions', () => {
		assert.deepEqual(nextRuns('0 0 3 * * *', 'UTC', from('2026-01-01T00:00:00Z'), 3), []);
		assert.deepEqual(nextRuns('@reboot', 'UTC', from('2026-01-01T00:00:00Z'), 3), []);
	});
});
