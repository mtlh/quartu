import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BoundedCapture, MAX_CAPTURE_CHARS, executeRun, truncateOutput } from '../src/run.js';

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

describe('BoundedCapture', () => {
	it('keeps small output intact', () => {
		const c = new BoundedCapture();
		c.append('hello ');
		c.append('world');
		expect(c.toString()).toBe('hello world');
		expect(c.truncated).toBe(false);
	});

	it('caps retention at ~256KB while preserving head and tail', () => {
		const c = new BoundedCapture();
		c.append('HEAD-MARKER' + 'A'.repeat(200_000));
		for (let i = 0; i < 10; i++) c.append('B'.repeat(50_000));
		c.append('TAIL-MARKER');
		expect(c.totalSeen).toBeGreaterThan(MAX_CAPTURE_CHARS);
		expect(c.length).toBeLessThanOrEqual(MAX_CAPTURE_CHARS);
		expect(c.toString().length).toBeLessThanOrEqual(MAX_CAPTURE_CHARS);
		expect(c.truncated).toBe(true);
		expect(c.toString().startsWith('HEAD-MARKER')).toBe(true);
		expect(c.toString().endsWith('TAIL-MARKER')).toBe(true);
		// Downstream 8000-char report truncation still works on retained text.
		const report = truncateOutput(c.toString());
		expect(report.length).toBeLessThanOrEqual(8000);
		expect(report.startsWith('HEAD-MARKER')).toBe(true);
		expect(report.endsWith('TAIL-MARKER')).toBe(true);
	});

	it('handles a single huge chunk', () => {
		const c = new BoundedCapture(1000);
		c.append('x'.repeat(5000) + 'end');
		expect(c.length).toBeLessThanOrEqual(1000);
		expect(c.toString().endsWith('end')).toBe(true);
	});
});

describe('executeRun capture bound', () => {
	// executeRun spawns the command string via a shell on Windows only
	// (Quartu local jobs are Windows v1); on POSIX the `node "<script>"`
	// command line has no shell to parse it, so this end-to-end capture
	// test only runs where the product runs. BoundedCapture unit tests
	// above cover the logic platform-independently.
	it.skipIf(process.platform !== 'win32')(
		'bounds memory/report size for a >300KB-output job',
		async () => {
		const script = join(tmpdir(), `quartu-run-cap-${process.pid}.js`);
		writeFileSync(
			script,
			"process.stdout.write('A'.repeat(400000)); process.stdout.write('ENDMARKER');\n"
		);
		const result = await executeRun(
			{ id: 'loud', name: 'Loud', command: `node "${script}"` },
			{ timeoutMs: 30_000 }
		);
		expect(result.exitCode).toBe(0);
		expect(result.stdout.length).toBeLessThanOrEqual(8000);
		expect(result.stdout.startsWith('AAAA')).toBe(true);
		expect(result.stdout.endsWith('ENDMARKER')).toBe(true);
		expect(result.stdout).toContain('[truncated]');
	}, 30_000);
});
