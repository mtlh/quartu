#!/usr/bin/env node
/**
 * Benchmarks the Quartu CLI itself: startup paths and bundle size.
 *
 * Adapted from pulse-audit's scripts/cli-bench.mjs — this is the payload of
 * the `cli-startup` command action in .pulse.json, so `pulse audit` verifies
 * Quartu's own CLI is still fast. Each case runs once as a discarded warm-up,
 * then --samples times; the median process wall time is reported. When
 * PULSE_ACTION_METRICS_FILE is set (command actions do this), the metric bag
 * is written there as well as printed.
 *
 * Requires a CLI build (`npm --prefix cli run build`, or `npm run bench:cli`
 * which builds first): it measures cli/dist exactly as shipped.
 *
 * Offline cases only: --version/--help must stay fast (lazy command loading),
 * and `list --json` reads only local state. XDG_CONFIG_HOME is pointed at an
 * empty temp dir so the developer's real ~/.quartu snapshot is neither read
 * nor able to skew timings. Exit codes are part of the contract: every case
 * must exit 0.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const cli = path.join(repoRoot, 'cli', 'dist', 'cli.js');
const distDir = path.join(repoRoot, 'cli', 'dist');

function parseArgs(argv) {
	const options = { samples: undefined, json: false, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--json') options.json = true;
		else if (arg === '--help' || arg === '-h') options.help = true;
		else if (arg === '--samples') {
			index += 1;
			options.samples = Number(argv[index]);
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return options;
}

const options = parseArgs(process.argv.slice(2));
if (options.help) {
	console.log(
		'Usage: node scripts/cli-bench.mjs [--samples 7] [--json]\n' +
			'Samples come from --samples, then QUARTU_CLI_BENCH_SAMPLES, then the default of 7.'
	);
	process.exit(0);
}

const envSamples = process.env.QUARTU_CLI_BENCH_SAMPLES;
const samples = options.samples ?? (envSamples === undefined ? 7 : Number(envSamples));
if (!Number.isInteger(samples) || samples < 1 || samples > 15) {
	console.error('--samples must be an integer between 1 and 15.');
	process.exit(2);
}

if (!existsSync(cli)) {
	console.error('cli/dist/cli.js is missing. Run "npm run bench:cli" (builds first).');
	process.exit(2);
}

const benchHome = mkdtempSync(path.join(tmpdir(), 'quartu-bench-'));

// Each case is one cold Node process, exactly how a user invokes the CLI.
// `expectStatus` defaults to 0; the unknown-command case asserts
// commander's exit-1 error path stays on the fast startup path too.
const cases = [
	{ metric: 'versionMs', args: [cli, '--version'] },
	{ metric: 'helpMs', args: [cli, '--help'] },
	{ metric: 'doctorHelpMs', args: [cli, 'doctor', '--help'] },
	{ metric: 'addHttpHelpMs', args: [cli, 'add-http', '--help'] },
	{ metric: 'listMs', args: [cli, 'list', '--json'] },
	{ metric: 'listOfflineMs', args: [cli, 'list', '--offline', '--json'] },
	{ metric: 'statusOfflineMs', args: [cli, 'status', '--offline', '--json'] },
	{ metric: 'unknownCmdMs', args: [cli, 'boguscmd'], expectStatus: 1 }
];

function runOnce(label, args, expectStatus = 0) {
	const started = performance.now();
	const result = spawnSync(process.execPath, args, {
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
			`${label} failed (exit ${result.status ?? 'none'}): ${result.error?.message ?? detail}`
		);
	}
	return durationMs;
}

function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function dirBytes(dir) {
	let total = 0;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) total += dirBytes(full);
		else if (entry.isFile()) total += statSync(full).size;
	}
	return total;
}

try {
	const metrics = {};
	for (const testCase of cases) {
		runOnce(testCase.metric, testCase.args, testCase.expectStatus); // discarded warm-up
		const timings = [];
		for (let index = 0; index < samples; index += 1) {
			timings.push(runOnce(testCase.metric, testCase.args, testCase.expectStatus));
		}
		metrics[testCase.metric] = Math.round(median(timings));
	}
	metrics.distBytes = dirBytes(distDir);
	metrics.cliJsBytes = statSync(cli).size;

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
}
