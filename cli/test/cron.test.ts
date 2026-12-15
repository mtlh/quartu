import { describe, expect, it } from 'vitest';
import {
	cronValidationError,
	isValidCron,
	normalizeCronExpr
} from '../src/cron.js';

/**
 * CLI-side cron validation for the extended dialect. The VALID/INVALID
 * tables below mirror src/lib/cron.test.ts (the web parser's home, run via
 * `npm test` at the repo root with Node's built-in runner) — the two
 * parsers must stay in parity, so keep the tables in sync when extending
 * the dialect. (The CLI suite cannot import the web parser directly: its
 * tsconfig extends $app/tsconfig, unresolvable on a cli-only checkout.)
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

describe('cron validator (CLI parity with the web dialect)', () => {
	it.each(VALID)('accepts %s', (expr) => {
		expect(isValidCron(expr), expr).toBe(true);
		expect(cronValidationError(expr), expr).toBeNull();
	});

	it.each(INVALID)('rejects %s with a reason', (expr) => {
		expect(isValidCron(expr), expr).toBe(false);
		expect(cronValidationError(expr), expr).not.toBeNull();
	});

	it('rejects 6/7-field forms with the 1-minute-granularity rationale', () => {
		for (const expr of ['0 0 3 * * *', '0 0 0 3 * * *']) {
			expect(cronValidationError(expr)).toContain('not supported');
			expect(cronValidationError(expr)).toContain('1-minute granularity');
		}
	});

	it('names the supported aliases for unknown ones', () => {
		expect(cronValidationError('@reboot')).toContain('@weekly');
	});
});

describe('normalizeCronExpr (CLI copy, mirrors the web normaliser)', () => {
	it.each([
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
	])('normalises %s -> %s', (expr, expected) => {
		expect(normalizeCronExpr(expr), expr).toBe(expected);
		expect(isValidCron(expected), expected).toBe(true);
	});

	it.each(INVALID)('returns null for %s', (expr) => {
		expect(normalizeCronExpr(expr), expr).toBeNull();
	});
});
