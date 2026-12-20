import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { dateTimeAttr, formatDateTime, formatDurationMs, formatPercent } from './format.ts';

describe('formatDateTime', () => {
	it('renders missing values as an em dash', () => {
		assert.equal(formatDateTime(null), '—');
		assert.equal(formatDateTime(undefined), '—');
		assert.equal(formatDateTime(''), '—');
	});

	it('passes unparseable values through unchanged', () => {
		assert.equal(formatDateTime('not-a-date'), 'not-a-date');
	});

	it('formats a valid ISO instant in UTC with an explicit zone', () => {
		assert.equal(formatDateTime('2026-12-15T17:36:00Z'), '15 Dec 2026, 17:36 UTC');
		assert.equal(formatDateTime('2026-12-20T00:57:00Z'), '20 Dec 2026, 00:57 UTC');
	});

	it('is independent of the runtime timezone (SSR/hydration parity)', () => {
		const formatUrl = new URL('./format.ts', import.meta.url).href;
		const script = `import { formatDateTime } from ${JSON.stringify(formatUrl)}; process.stdout.write(formatDateTime('2026-12-15T17:36:00Z'));`;
		const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
			env: { ...process.env, TZ: 'America/New_York' },
			encoding: 'utf8'
		});
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout, '15 Dec 2026, 17:36 UTC');
	});
});

describe('formatDurationMs', () => {
	it('renders sub-second, seconds and minutes', () => {
		assert.equal(formatDurationMs(0), '0 ms');
		assert.equal(formatDurationMs(850.4), '850 ms');
		assert.equal(formatDurationMs(3200), '3.2 s');
		assert.equal(formatDurationMs(3000), '3 s');
		assert.equal(formatDurationMs(65_000), '1 m 5 s');
		assert.equal(formatDurationMs(3_600_000), '60 m 0 s');
	});

	it('renders null/undefined/non-finite/negative as an em dash', () => {
		assert.equal(formatDurationMs(null), '—');
		assert.equal(formatDurationMs(undefined), '—');
		assert.equal(formatDurationMs(Number.NaN), '—');
		assert.equal(formatDurationMs(Number.POSITIVE_INFINITY), '—');
		assert.equal(formatDurationMs(-1), '—');
	});
});

describe('formatPercent', () => {
	it('renders a clamped whole percent', () => {
		assert.equal(formatPercent(0), '0%');
		assert.equal(formatPercent(0.926), '93%');
		assert.equal(formatPercent(1), '100%');
		assert.equal(formatPercent(1.5), '100%');
		assert.equal(formatPercent(-0.2), '0%');
	});

	it('renders null/undefined/non-finite as an em dash', () => {
		assert.equal(formatPercent(null), '—');
		assert.equal(formatPercent(undefined), '—');
		assert.equal(formatPercent(Number.NaN), '—');
	});
});

describe('dateTimeAttr', () => {
	it('canonicalises parseable instants to ISO', () => {
		assert.equal(dateTimeAttr('2026-12-15T17:36:00Z'), '2026-12-15T17:36:00.000Z');
	});

	it('returns undefined for missing/unparseable values', () => {
		assert.equal(dateTimeAttr(null), undefined);
		assert.equal(dateTimeAttr(undefined), undefined);
		assert.equal(dateTimeAttr(''), undefined);
		assert.equal(dateTimeAttr('nope'), undefined);
	});
});
