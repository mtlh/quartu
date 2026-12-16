import { describe, expect, it } from 'vitest';
import { cronValidationError, isValidCron, normalizeCronExpr } from '../src/cron.js';
import { CRON_INVALID, CRON_NORMALIZE_CASES, CRON_VALID } from '../../src/lib/cron-cases.js';

/**
 * CLI-side cron validation via the re-export shim in cli/src/cron.ts (the
 * canonical parser is src/lib/cron-parse.ts). The VALID/INVALID/normalisation
 * tables come from src/lib/cron-cases.ts, shared with the web suite
 * (src/lib/cron.test.ts) — one corpus, one implementation, both runners.
 */

describe('cron validator (canonical dialect, via the CLI shim)', () => {
	it.each(CRON_VALID)('accepts %s', (expr) => {
		expect(isValidCron(expr), expr).toBe(true);
		expect(cronValidationError(expr), expr).toBeNull();
	});

	it.each(CRON_INVALID)('rejects %s with a reason', (expr) => {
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

describe('normalizeCronExpr (canonical normaliser, via the CLI shim)', () => {
	it.each(CRON_NORMALIZE_CASES)('normalises %s -> %s', (expr, expected) => {
		expect(normalizeCronExpr(expr), expr).toBe(expected);
		expect(isValidCron(expected), expected).toBe(true);
	});

	it.each(CRON_INVALID)('returns null for %s', (expr) => {
		expect(normalizeCronExpr(expr), expr).toBeNull();
	});
});
