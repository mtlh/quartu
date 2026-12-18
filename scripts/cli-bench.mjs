#!/usr/bin/env node
/**
 * Benchmarks the Quartu CLI itself: startup paths and bundle size.
 *
 * Adapted from pulse-audit's scripts/cli-bench.mjs — this is the payload of
 * the `cli-*` command actions in .pulse.json, so `pulse audit` verifies every
 * Quartu command stays fast, not just the
 * entry point. Each case runs once as a discarded warm-up, then --samples
 * times (per-case `samples` overrides the default for slow OS probes);
 * the median process wall time is reported. When
 * PULSE_ACTION_METRICS_FILE is set (command actions do this), the metric
 * bag is written there as well as printed.
 *
 * Requires a CLI build (`npm --prefix cli run build`, or `npm run bench:cli`
 * which builds first): it measures cli/dist exactly as shipped.
 *
 * Hermetic and offline: XDG_CONFIG_HOME is pointed at an empty temp dir so
 * the developer's real ~/.quartu snapshot is neither read nor able to skew
 * timings, and every case is chosen to need no server and no schtasks
 * writes. Exit codes are part of the contract and vary per case:
 *   help/version/success cases exit 0; no-config and not-found error
 *   paths exit 2 (ConfigError); commander usage errors exit 1.
 * `scan` and a real `doctor` run probe the native scheduler (schtasks on
 * Windows, crontab on Linux/macOS), so on Windows they take seconds
 * (budgeted loose/warn, sampled less); on Linux CI both are fast.
 *
 * Suites (--suite, default all):
 *   help    --version, top-level --help/help, and <cmd> --help for every
 *           command (incl. the create-http and rm aliases) — the paths
 *           that must never regress into loading the full program.
 *   offline — executable success paths with no config/server: list/status
 *           local fallbacks, import-cloudflare --dry-run over an empty
 *           dir, prune/uninstall dry-runs, scan, doctor.
 *   errors  — every remaining command's executable path: unknown
 *           command/option, missing required args/options, invalid cron,
 *           and the no-config/not-found failures of init/sync/machines/
 *           runs/show/run/install/add/add-http/enable/disable/delete.
 *   size    — cli/dist entry-chunk sizes by module prefix (hashed chunk
 *           names churn per build; entry prefixes do not), the shared
 *           chunk-*.js total, file count, and the whole-dist total.
 *
 * Together: every command in cli/src/main.ts has a --help case AND at
 * least one executable case. Adding a command means adding both.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const BENCH_NOPE = 'bench-nope';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(repoRoot, 'cli', 'dist', 'cli.js');
const distDir = path.join(repoRoot, 'cli', 'dist');

function parseArgs(argv) {
	const options = { samples: undefined, json: false, help: false, suite: 'all' };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--json') options.json = true;
		else if (arg === '--help' || arg === '-h') options.help = true;
		else if (arg === '--samples') {
			index += 1;
			options.samples = Number(argv[index]);
		} else if (arg === '--suite') {
			index += 1;
			options.suite = argv[index];
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return options;
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
	console.log(
		'Usage: node scripts/cli-bench.mjs [--samples 7] [--json] [--suite help|offline|errors|size|all]\n' +
			'Samples come from --samples, then QUARTU_CLI_BENCH_SAMPLES, then the default of 7\n' +
			'(slow OS-probe cases override that with their own sample count).'
	);
	process.exit(0);
}

const SUITES = ['help', 'offline', 'errors', 'size'];
if (options.suite !== 'all' && !SUITES.includes(options.suite)) {
	console.error(`--suite must be one of: all, ${SUITES.join(', ')}.`);
	process.exit(2);
}

const envSamples = process.env.QUARTU_CLI_BENCH_SAMPLES;
const defaultSamples = options.samples ?? (envSamples === undefined ? 7 : Number(envSamples));
if (!Number.isInteger(defaultSamples) || defaultSamples < 1 || defaultSamples > 15) {
	console.error('--samples must be an integer between 1 and 15.');
	process.exit(2);
}

if (!existsSync(cli)) {
	console.error('cli/dist/cli.js is missing. Run "npm run bench:cli" (builds first).');
	process.exit(2);
}

// Each case is one cold Node process, exactly how a user invokes the CLI.
// `{emptyDir}` in args is replaced with a fresh empty temp dir (the
// import-cloudflare dry-run scans it). `expectStatus` defaults to 0.
const helpCases = [
	{ metric: 'versionMs', args: ['--version'] },
	{ metric: 'helpMs', args: ['--help'] },
	{ metric: 'helpCmdMs', args: ['help'] },
	{ metric: 'initHelpMs', args: ['init', '--help'] },
	{ metric: 'doctorHelpMs', args: ['doctor', '--help'] },
	{ metric: 'scanHelpMs', args: ['scan', '--help'] },
	{ metric: 'syncHelpMs', args: ['sync', '--help'] },
	{ metric: 'importCloudflareHelpMs', args: ['import-cloudflare', '--help'] },
	{ metric: 'listHelpMs', args: ['list', '--help'] },
	{ metric: 'runHelpMs', args: ['run', '--help'] },
	{ metric: 'installHelpMs', args: ['install', '--help'] },
	{ metric: 'uninstallHelpMs', args: ['uninstall', '--help'] },
	{ metric: 'pruneHelpMs', args: ['prune', '--help'] },
	{ metric: 'statusHelpMs', args: ['status', '--help'] },
	{ metric: 'machinesHelpMs', args: ['machines', '--help'] },
	{ metric: 'showHelpMs', args: ['show', '--help'] },
	{ metric: 'runsHelpMs', args: ['runs', '--help'] },
	{ metric: 'addHelpMs', args: ['add', '--help'] },
	{ metric: 'addHttpHelpMs', args: ['add-http', '--help'] },
	{ metric: 'createHttpHelpMs', args: ['create-http', '--help'] },
	{ metric: 'enableHelpMs', args: ['enable', '--help'] },
	{ metric: 'disableHelpMs', args: ['disable', '--help'] },
	{ metric: 'deleteHelpMs', args: ['delete', '--help'] },
	{ metric: 'rmHelpMs', args: ['rm', '--help'] }
];

const offlineCases = [
	{ metric: 'listMs', args: ['list', '--json'] },
	{ metric: 'listOfflineMs', args: ['list', '--offline', '--json'] },
	{ metric: 'listLocalOfflineMs', args: ['list', '--local', '--offline', '--json'] },
	{ metric: 'statusMs', args: ['status', '--json'] },
	{ metric: 'statusOfflineMs', args: ['status', '--offline', '--json'] },
	{
		metric: 'importCloudflareDryRunMs',
		args: ['import-cloudflare', '--dry-run', '--json', '{emptyDir}']
	},
	{ metric: 'uninstallDryRunMs', args: ['uninstall', 'benchjob', '--dry-run', '--json'] },
	{ metric: 'pruneDryRunMs', args: ['prune', '--dry-run', '--json'] },
	{ metric: 'pruneMs', args: ['prune', '--json'] },
	// Slow only where schtasks exists (Windows): fewer samples, loose budgets.
	// scan succeeds on every supported platform (schtasks / user crontab);
	// only unsupported platforms assert the exit-2 path.
	{
		metric: 'scanMs',
		args: ['scan', '--json'],
		samples: 3,
		expectStatus: ['win32', 'linux', 'darwin'].includes(process.platform) ? 0 : 2
	},
	{ metric: 'doctorExecMs', args: ['doctor', '--json'], samples: 3, expectStatus: 2 }
];

const errorCases = [
	{ metric: 'unknownCmdMs', args: ['boguscmd'], expectStatus: 1 },
	{ metric: 'unknownOptionMs', args: ['--bogus'], expectStatus: 1 },
	{ metric: 'runMissingArgMs', args: ['run'], expectStatus: 1 },
	{ metric: 'initMissingMs', args: ['init', '--json'], expectStatus: 2 },
	{ metric: 'syncDryRunNoConfigMs', args: ['sync', '--dry-run', '--json'], expectStatus: 2 },
	{ metric: 'machinesNoConfigMs', args: ['machines', '--json'], expectStatus: 2 },
	{ metric: 'runsNoConfigMs', args: ['runs', '--json'], expectStatus: 2 },
	{ metric: 'showNotFoundMs', args: ['show', BENCH_NOPE, '--json'], expectStatus: 2 },
	{ metric: 'runNotFoundMs', args: ['run', BENCH_NOPE, '--json'], expectStatus: 2 },
	{
		metric: 'installDryRunNotFoundMs',
		args: ['install', BENCH_NOPE, '--dry-run', '--json'],
		expectStatus: 2
	},
	{ metric: 'addMissingOptsMs', args: ['add', '--json'], expectStatus: 1 },
	{
		metric: 'addInvalidCronMs',
		args: ['add', 'bench', '--cron', 'bad', '--cmd', 'echo hi', '--json'],
		expectStatus: 2
	},
	{
		metric: 'addHttpInvalidCronMs',
		args: ['add-http', 'bench', '--url', 'https://example.com/', '--cron', 'bad', '--json'],
		expectStatus: 2
	},
	{
		metric: 'addHttpNoConfigMs',
		args: ['add-http', 'bench', '--url', 'https://example.com/', '--cron', '0 3 * * *', '--json'],
		expectStatus: 2
	},
	{ metric: 'enableNoConfigMs', args: ['enable', 'bench', '--json'], expectStatus: 2 },
	{ metric: 'disableNoConfigMs', args: ['disable', 'bench', '--json'], expectStatus: 2 },
	{ metric: 'deleteNotFoundMs', args: ['delete', 'bench', '--json'], expectStatus: 2 }
];

const timedCasesBySuite = { help: helpCases, offline: offlineCases, errors: errorCases };

const benchHome = mkdtempSync(path.join(tmpdir(), 'quartu-bench-'));
const emptyDir = mkdtempSync(path.join(tmpdir(), 'quartu-bench-empty-'));

function runOnce(label, rawArgs, expectStatus = 0) {
	const args = rawArgs.map((a) => (a === '{emptyDir}' ? emptyDir : a));
	const started = performance.now();
	const result = spawnSync(process.execPath, [cli, ...args], {
		cwd: repoRoot,
		env: {
			...process.env,
			NO_COLOR: '1',
			XDG_CONFIG_HOME: benchHome,
			USERPROFILE: benchHome
		},
		encoding: 'utf8',
		timeout: 60_000,
		maxBuffer: 10 * 1024 * 1024,
		windowsHide: true
	});
	const durationMs = performance.now() - started;
	if (result.error || result.status !== expectStatus) {
		const detail = (result.stderr ?? '').trim().split(/\r?\n/).slice(-3).join(' ');
		throw new Error(
			`${label} failed (exit ${result.status ?? 'none'}, expected ${expectStatus}): ${result.error?.message ?? detail}`
		);
	}
	return durationMs;
}

function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function dirFiles(dir) {
	const files = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) files.push(...dirFiles(full));
		else files.push(full);
	}
	return files;
}

/** Bytes of every dist file whose name starts with `prefix` (e.g. `main-`). */
function prefixBytes(files, prefix) {
	return files
		.filter((f) => path.basename(f).startsWith(prefix))
		.reduce((sum, f) => sum + statSync(f).size, 0);
}

function sizeMetrics() {
	const files = dirFiles(distDir);
	return {
		distBytes: files.reduce((sum, f) => sum + statSync(f).size, 0),
		fileCount: files.length,
		cliJsBytes: statSync(cli).size,
		mainBytes: prefixBytes(files, 'main-'),
		doctorBytes: prefixBytes(files, 'doctor-'),
		scanWindowsBytes: prefixBytes(files, 'scan-windows-'),
		installBytes: prefixBytes(files, 'install-'),
		cloudflareBytes: prefixBytes(files, 'cloudflare-'),
		runBytes: prefixBytes(files, 'run-'),
		cronBytes: prefixBytes(files, 'cron-'),
		configBytes: prefixBytes(files, 'config-'),
		clientBytes: prefixBytes(files, 'client-'),
		stateBytes: prefixBytes(files, 'state-'),
		pathsBytes: prefixBytes(files, 'paths-'),
		chunkBytes: prefixBytes(files, 'chunk-')
	};
}

try {
	const suites = options.suite === 'all' ? [...SUITES.slice(0, 3), 'size'] : [options.suite];
	const metrics = {};
	for (const suite of suites) {
		if (suite === 'size') {
			Object.assign(metrics, sizeMetrics());
			continue;
		}
		for (const testCase of timedCasesBySuite[suite]) {
			const samples = testCase.samples ?? defaultSamples;
			runOnce(testCase.metric, testCase.args, testCase.expectStatus); // discarded warm-up
			const timings = [];
			for (let index = 0; index < samples; index += 1) {
				timings.push(runOnce(testCase.metric, testCase.args, testCase.expectStatus));
			}
			metrics[testCase.metric] = Math.round(median(timings));
		}
	}

	const metricsFile = process.env.PULSE_ACTION_METRICS_FILE;
	if (metricsFile) {
		writeFileSync(metricsFile, `${JSON.stringify({ metrics })}\n`, 'utf8');
	}

	if (options.json) {
		console.log(JSON.stringify(metrics, null, 2));
	} else {
		for (const [name, value] of Object.entries(metrics)) {
			console.log(`${name}: ${value}`);
		}
	}
} finally {
	rmSync(benchHome, { recursive: true, force: true });
	rmSync(emptyDir, { recursive: true, force: true });
}
