import { describe, expect, it } from 'vitest';
import { truncateOutput } from '../src/run.js';

describe('truncateOutput', () => {
	it('leaves short text alone', () => {
		expect(truncateOutput('hello')).toBe('hello');
	});
	it('truncates long text to at most 8000 chars with head and tail preserved', () => {
		const long = 'A'.repeat(5000) + 'B'.repeat(5000);
		const out = truncateOutput(long);
		expect(out.length).toBeLessThanOrEqual(8000);
		expect(out.startsWith('AAAA')).toBe(true);
		expect(out.endsWith('BBBB')).toBe(true);
		expect(out).toContain('[truncated]');
	});
});
