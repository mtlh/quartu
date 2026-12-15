import { TOP_LEVEL_HELP } from './help-text.js';
import { CLI_VERSION } from './version.js';

/**
 * Tiny entry point. `--version` and top-level `--help` are answered here,
 * without loading commander/picocolors or any command definitions — they
 * are the paths shell completions, `npx` smoke checks and CI hit most.
 * Everything else dynamically imports main.ts (the full program).
 *
 * Only the exact single-argument forms fast-path; anything else (extra
 * flags, subcommands, `help <cmd>`) goes through commander unchanged, so
 * its parsing/error behaviour is preserved bit-for-bit.
 */
const args = process.argv.slice(2);
if (args.length === 1 && (args[0] === '--version' || args[0] === '-V')) {
	process.stdout.write(`${CLI_VERSION}\n`);
} else if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
	process.stdout.write(TOP_LEVEL_HELP);
} else {
	const { runMain } = await import('./main.js');
	await runMain();
}
