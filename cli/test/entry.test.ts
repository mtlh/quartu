import { describe, expect, it } from 'vitest';
import { TOP_LEVEL_HELP } from '../src/help-text.js';
import { createProgram } from '../src/main.js';
import { CLI_VERSION } from '../src/version.js';

/**
 * cli.ts fast-paths `--version`/`--help` without loading commander, so the
 * static help text and version must stay byte-identical to what commander
 * would print. If a command/option changes, update help-text.ts (capture
 * `node dist/cli.js --help`) — this test fails until it matches again.
 */
describe('cli entry fast paths', () => {
	it('TOP_LEVEL_HELP matches commander helpInformation()', () => {
		// Commander wraps help to the terminal width; the fast-path text is
		// the canonical 80-column rendering captured from a pipe.
		const stdout = process.stdout as unknown as { columns?: number };
		const original = stdout.columns;
		stdout.columns = 80;
		try {
			expect(TOP_LEVEL_HELP).toBe(createProgram().helpInformation());
		} finally {
			stdout.columns = original;
		}
	});

	it('program version is CLI_VERSION', () => {
		expect(createProgram().version()).toBe(CLI_VERSION);
	});
});
