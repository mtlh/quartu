import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { Command } from 'commander';
import pc from 'picocolors';
// cli.ts answers `--version`/top-level `--help` itself and only imports
// this module for real commands; inside actions, config (Zod), client,
// state and cron validation likewise load lazily (see
// scripts/cli-bench.mjs). Error helpers below duck-type on `name`
// (ConfigError/QuartuApiError) instead of instanceof.
import { CLI_VERSION } from './version.js';
import type { QuartuClient, RegistryJob, RegistryRunSeries } from './client.js';
import type { ProjectJob } from './config.js';
import type { StateDiff, StateJobSnapshot } from './state.js';

const OUT_OPTION = '--out <path>';
const CRON_OPTION = '--cron <expr>';

interface GlobalOpts {
	config?: string;
	json?: boolean;
	quiet?: boolean;
}

function withDefault<T>(value: T | null | undefined, fallback: T): T {
	return value ?? fallback;
}

function mergedOpts(cmd: Command): GlobalOpts {
	const g = cmd.optsWithGlobals<GlobalOpts>();
	const local = cmd.opts<GlobalOpts>();
	return {
		config: local.config ?? g.config,
		json: local.json ?? g.json,
		quiet: local.quiet ?? g.quiet
	};
}

function info(opts: GlobalOpts, msg: string): void {
	if (opts.quiet && !opts.json) return;
	// --json: progress/warnings go to stderr, never stdout.
	process.stderr.write(`${msg}\n`);
}

function warn(opts: GlobalOpts, msg: string): void {
	process.stderr.write(`${msg}\n`);
}

function printJson(value: unknown): void {
	process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function exitCodeForError(e: unknown): number {
	const name = e instanceof Error ? e.name : '';
	if (name === 'ConfigError') return 2;
	if (name === 'QuartuApiError') return 1;
	// schtasks/crontab failures (incl. uninstall of an entry that is not
	// found) are tool/check failures -> 1; usage/config problems above stay 2.
	if (name === 'SchtasksError' || name === 'CrontabError') return 1;
	if (name === 'StateError') return 2;
	return 2;
}

function errorMessage(e: unknown): string {
	if (e instanceof Error && e.name === 'QuartuApiError') {
		const status = (e as { status?: unknown }).status;
		return `Server error (HTTP ${typeof status === 'number' && status ? status : 'network'}): ${e.message}`;
	}
	return e instanceof Error ? e.message : String(e);
}

function fail(opts: GlobalOpts, e: unknown): never {
	process.stderr.write(pc.red(`Error: ${errorMessage(e)}\n`));
	process.exit(exitCodeForError(e));
}

function addCommon(cmd: Command): Command {
	return cmd
		.option('-c, --config <path>', 'config file (machine or project .quartu.json)')
		.option('--json', 'machine-readable JSON to stdout (progress to stderr)')
		.option('--quiet', 'suppress tables/progress, keep errors');
}

function pad(s: string, w: number): string {
	return s.length >= w ? s.slice(0, w) : s.padEnd(w);
}

async function promptMissing(
	label: string,
	flagValue: string | undefined
): Promise<string | undefined> {
	if (flagValue !== undefined) return flagValue;
	if (!process.stdin.isTTY || !process.stdout.isTTY) return undefined;
	const rl = createInterface({ input: process.stdin, output: process.stderr });
	try {
		const answer = await rl.question(`${label}: `);
		const v = answer.trim();
		return v.length > 0 ? v : undefined;
	} finally {
		rl.close();
	}
}

/* ---------- shared executors (sync/install cmd + `add --sync/--install`) ---------- */

interface SyncSummary {
	dryRun: boolean;
	diff: StateDiff;
	scanned: number;
	machineId?: string;
	accepted?: number;
	jobIds?: Record<string, string>;
}

async function performSync(opts: GlobalOpts, dryRun: boolean): Promise<SyncSummary> {
	const { loadMachineConfig, loadProjectConfig, projectJobJitterSeconds } =
		await import('./config.js');
	const { commandFingerprint, QuartuClient, heartbeatPayload } = await import('./client.js');
	const { defaultStatePath, diffJobs, loadState, saveState, snapshotState } =
		await import('./state.js');
	const config = loadMachineConfig(opts.config);
	const { nativeSchedulerLabel, scanNativeTasks } = await import('./scan-native.js');
	info(opts, `Scanning ${nativeSchedulerLabel()} (opt-in Quartu entries only)…`);
	const { toSyncJob, localTimeZone } = await import('./scan-windows.js');
	const scannedTasks = await scanNativeTasks();
	const project = loadProjectConfig(opts.config);
	const projectJobs = project?.config.jobs ?? [];
	const covered = new Set(scannedTasks.flatMap((j) => [j.nativeId, j.name]));
	const localJobs: StateJobSnapshot[] = [
		...scannedTasks.map((t) => {
			const matchingProjectJob = projectJobs.find(
				(j) => j.id === t.nativeId || j.id === t.name || j.name === t.name
			);
			return {
				...toSyncJob(t),
				command: t.command,
				jitterSeconds: projectJobJitterSeconds(matchingProjectJob ?? {})
			};
		}),
		...projectJobs
			.filter((j) => !covered.has(j.id) && !covered.has(j.name))
			.map((j) => ({
				nativeId: j.id,
				name: j.name,
				cronExpr: j.cron,
				timezone: localTimeZone(),
				commandFingerprint: commandFingerprint(j.cmd),
				command: j.cmd,
				jitterSeconds: projectJobJitterSeconds(j),
				enabled: true,
				source: 'imported' as const,
				target: 'local' as const,
				nextRunAt: null,
				lastStatus: null
			}))
	];
	const scanned = localJobs.map(({ command: localCommand, ...wire }) => ({
		...wire,
		commandFingerprint:
			wire.commandFingerprint ?? (localCommand ? commandFingerprint(localCommand) : null)
	}));
	const statePath = defaultStatePath();
	const prev = loadState(statePath);
	const diff = diffJobs(prev, localJobs);
	if (dryRun) return { dryRun: true, diff, scanned: scanned.length };

	const client = new QuartuClient({ serverUrl: config.serverUrl, token: config.token });
	const machine = heartbeatPayload(config.machineName);
	info(opts, 'Sending heartbeat…');
	const hb = await client.heartbeat(machine);
	info(opts, `Syncing ${scanned.length} job(s)…`);
	const res = await client.sync({ machine, jobs: scanned });
	saveState(
		snapshotState(localJobs, {
			machineId: res.machineId || hb.machineId,
			jobIds: withDefault(res.jobIds, {}),
			serverUrl: config.serverUrl
		}),
		statePath
	);
	return {
		dryRun: false,
		diff,
		scanned: scanned.length,
		machineId: res.machineId,
		accepted: res.accepted,
		jobIds: res.jobIds
	};
}

interface InstallSummary {
	id: string;
	cron: string;
	/** `\Quartu\<segment>` on Windows; `quartu:<segment>` on Linux/macOS. */
	taskName: string;
	tr: string;
	schedule: unknown;
	command: string;
	args: string[];
	verified?: boolean;
	backend: 'schtasks' | 'crontab';
}

/** Remove only the Quartu-managed native entry for a job (uninstall + delete --uninstall). */
async function performUninstall(
	opts: GlobalOpts,
	rawId: string,
	dryRun: boolean
): Promise<{ taskName: string; command: string; args: string[] }> {
	const { ConfigError } = await import('./config.js');
	if (process.platform === 'win32') {
		const {
			buildDeleteArgs,
			deleteScheduledTask,
			formatSchtasksCommand,
			isQuartuTaskName,
			sanitizeTaskSegment
		} = await import('./install.js');
		const segment = sanitizeTaskSegment(rawId);
		if (!segment) {
			throw new ConfigError(
				`Refusing to uninstall: id "${rawId}" has no usable task name segment.`
			);
		}
		// Sanitization strips path separators, so the result can never escape
		// the \Quartu\ namespace; assert anyway before touching schtasks.
		const taskName = `\\Quartu\\${segment}`;
		if (!isQuartuTaskName(taskName)) {
			throw new ConfigError(`Refusing to uninstall "${taskName}": not a \\Quartu\\ task.`);
		}
		if (segment !== rawId)
			warn(opts, `Warning: task name segment "${rawId}" sanitized to "${segment}".`);
		const args = buildDeleteArgs(taskName);
		const command = formatSchtasksCommand(args);
		if (dryRun) return { taskName, command, args };
		info(opts, `Uninstalling ${taskName}…`);
		// A missing task surfaces as SchtasksError -> exit 1 (documented):
		// the requested end state was not reached, but this is not a usage error.
		await deleteScheduledTask(taskName);
		return { taskName, command, args };
	}
	if (process.platform === 'linux' || process.platform === 'darwin') {
		const { quartuNativeId, segmentFromQuartuRef } = await import('./crontab.js');
		const segment = segmentFromQuartuRef(rawId);
		if (!segment) {
			throw new ConfigError(`Refusing to uninstall: id "${rawId}" has no usable segment.`);
		}
		if (segment !== rawId && segment !== rawId.trim().replace(/^quartu:/, '')) {
			warn(opts, `Warning: crontab segment "${rawId}" sanitized to "${segment}".`);
		}
		const taskName = quartuNativeId(segment);
		const command = `remove user-crontab line tagged # quartu:${segment}`;
		const args = ['crontab', '-l', '|', 'remove', `# quartu:${segment}`, '|', 'crontab', '-'];
		if (dryRun) return { taskName, command, args };
		const { uninstallPosixEntry } = await import('./posix.js');
		info(opts, `Uninstalling ${taskName}…`);
		await uninstallPosixEntry({ id: segment });
		return { taskName, command, args };
	}
	throw new ConfigError(
		`uninstall is supported on Windows, Linux, and macOS (got platform "${process.platform}").`
	);
}

async function performInstall(
	opts: GlobalOpts,
	input: { id: string; cron?: string; name?: string; dryRun: boolean }
): Promise<InstallSummary> {
	const { ConfigError, loadProjectConfig } = await import('./config.js');
	const { defaultStatePath, loadState } = await import('./state.js');
	const { resolveInstallConfigPath, resolveInstallJob, resolveCliEntry } =
		await import('./install.js');
	const { dryRun } = input;
	const project = loadProjectConfig(opts.config);
	const state = loadState(defaultStatePath());
	const job = resolveInstallJob(input.id, { projectJobs: project?.config.jobs ?? [], state });
	if (!job) {
		throw new ConfigError(
			`Job not found locally: ${input.id} (check .quartu.json or run \`quartu sync\` first)`
		);
	}
	const cronExpr = input.cron ?? job.cronExpr;
	if (!cronExpr) {
		throw new ConfigError(
			`Job ${job.id} has no cron expression — pass --cron "<expr>" (a 5-field cron expression).`
		);
	}
	const configPath = resolveInstallConfigPath(opts.config, project?.path);

	if (process.platform === 'linux' || process.platform === 'darwin') {
		const {
			buildPosixRunCommand,
			cronToCrontab,
			quartuNativeId,
			renderManagedCrontabLine,
			sanitizeQuartuSegment,
			unsupportedPosixCronMessage
		} = await import('./crontab.js');
		const cron = cronToCrontab(cronExpr);
		if (!cron) throw new ConfigError(unsupportedPosixCronMessage(cronExpr));
		const segmentSource = input.name ?? job.id;
		const segment = sanitizeQuartuSegment(segmentSource);
		if (!segment) {
			throw new ConfigError(`Refusing to install: id "${segmentSource}" has no usable segment.`);
		}
		if (segment !== segmentSource) {
			warn(opts, `Warning: crontab segment "${segmentSource}" sanitized to "${segment}".`);
		}
		const taskName = quartuNativeId(segment);
		const tr = buildPosixRunCommand({
			nodePath: process.execPath,
			cliEntry: resolveCliEntry(),
			configPath,
			id: job.id,
			trigger: 'scheduled'
		});
		const line = renderManagedCrontabLine({ segment, cronExpr: cron, command: tr });
		const command = line;
		const args = ['crontab', '-'];
		if (dryRun) {
			return { id: job.id, cron, taskName, tr, schedule: cron, command, args, backend: 'crontab' };
		}
		const { installPosixEntry } = await import('./posix.js');
		info(opts, `Installing ${taskName}…`);
		const { verified } = await installPosixEntry({ segment, cronExpr: cron, command: tr });
		if (!verified)
			warn(opts, `Warning: wrote ${taskName} but could not verify it by re-reading the crontab.`);
		return {
			id: job.id,
			cron,
			taskName,
			tr,
			schedule: cron,
			command,
			args,
			backend: 'crontab',
			verified
		};
	}

	if (process.platform !== 'win32') {
		throw new ConfigError(
			`install is supported on Windows, Linux, and macOS (got platform "${process.platform}").`
		);
	}
	const {
		buildCreateArgs,
		buildHiddenTaskCommand,
		buildRunCommand,
		createScheduledTask,
		cronToSchtasks,
		formatSchtasksCommand,
		hiddenRunnerScriptPath,
		sanitizeTaskSegment,
		unsupportedCronMessage,
		verifyScheduledTask,
		writeHiddenRunnerScript
	} = await import('./install.js');
	const schedule = cronToSchtasks(cronExpr);
	if (!schedule) throw new ConfigError(unsupportedCronMessage(cronExpr));
	const segmentSource = input.name ?? job.id;
	const segment = sanitizeTaskSegment(segmentSource);
	if (!segment) {
		throw new ConfigError(
			`Refusing to install: id "${segmentSource}" has no usable task name segment.`
		);
	}
	if (segment !== segmentSource) {
		warn(opts, `Warning: task name segment "${segmentSource}" sanitized to "${segment}".`);
	}
	const taskName = `\\Quartu\\${segment}`;
	const runnerCommand = buildRunCommand({
		nodePath: process.execPath,
		cliEntry: resolveCliEntry(),
		configPath,
		id: job.id,
		trigger: 'scheduled'
	});
	// Hide the console window: Task Scheduler launches the GUI-subsystem
	// wscript.exe running a per-job VBS launcher instead of node.exe directly.
	const runnerScript = hiddenRunnerScriptPath(segment);
	const tr = buildHiddenTaskCommand(runnerScript);
	const args = buildCreateArgs({ taskName, tr, schedule });
	const command = formatSchtasksCommand(args);
	if (dryRun)
		return {
			id: job.id,
			cron: cronExpr,
			taskName,
			tr,
			schedule,
			command,
			args,
			backend: 'schtasks'
		};
	info(opts, `Installing ${taskName}…`);
	writeHiddenRunnerScript(runnerScript, runnerCommand);
	await createScheduledTask(args);
	const verified = await verifyScheduledTask(taskName);
	if (!verified)
		warn(opts, `Warning: created ${taskName} but could not verify it with schtasks /query.`);
	return {
		id: job.id,
		cron: cronExpr,
		taskName,
		tr,
		schedule,
		command,
		args,
		backend: 'schtasks',
		verified
	};
}

/* ---------- server-registry helpers (web parity) ---------- */

async function registryClient(opts: GlobalOpts): Promise<QuartuClient> {
	const { loadMachineConfig } = await import('./config.js');
	const { QuartuClient } = await import('./client.js');
	const config = loadMachineConfig(opts.config);
	return new QuartuClient({ serverUrl: config.serverUrl, token: config.token });
}

/** Resolve a user reference (server id, nativeId or name) against the registry. */
async function resolveServerJob(client: QuartuClient, ref: string): Promise<RegistryJob | null> {
	const { jobs } = await client.listJobs();
	return (
		jobs.find((j) => j.id === ref) ??
		jobs.find((j) => j.nativeId !== null && j.nativeId === ref) ??
		jobs.find((j) => j.name === ref) ??
		null
	);
}

function fmtDate(d: string | null): string {
	if (!d) return '—';
	const date = new Date(d);
	return Number.isNaN(date.getTime()) ? d : date.toLocaleString();
}

/** Success rate 0–1 as a whole percent; null → "—". */
function fmtRate(rate: number | null): string {
	return rate === null ? '—' : `${Math.round(rate * 100)}%`;
}

/** Duration in seconds with one decimal; null → "—". */
function fmtSeconds(ms: number | null): string {
	return ms === null ? '—' : `${(ms / 1000).toFixed(1)}s`;
}

function jobStatus(j: RegistryJob): string {
	if (!j.enabled) return 'disabled';
	return j.lastStatus ?? 'unknown';
}

/** Sparkline trend lines for a series (duration = avg per bucket, success = rate per bucket). */
function seriesTrendLines(
	series: RegistryRunSeries | undefined,
	spark: (values: Array<number | null | undefined>, opts?: { min?: number; max?: number }) => string
): string[] {
	if (!series || series.buckets.length === 0) return [];
	const label = series.bucket === 'hour' ? 'hourly' : 'daily';
	const duration = spark(series.buckets.map((b) => b.avgDurationMs));
	const success = spark(
		series.buckets.map((b) => b.successRate),
		{ min: 0, max: 1 }
	);
	return [`${label} duration trend: ${duration}`, `${label} success trend:  ${success}`];
}

function formatRegistryJob(j: RegistryJob): string {
	const schedule = j.cronExpr ?? j.nativeSchedule ?? '—';
	const cmd =
		j.url ?? (j.commandFingerprint ? `sha256:${j.commandFingerprint.slice(0, 8)}…` : 'withheld');
	return (
		`${pad(j.name, 28)} ${pad(jobStatus(j), 9)} ${pad(schedule, 22)} ${pad(j.timezone, 14)} ` +
		`${pad(j.machineName ?? j.source, 18)} next: ${j.enabled ? fmtDate(j.nextRunAt) : '—'} last: ${fmtDate(j.lastRunAt)} ${cmd.slice(0, 60)}`
	);
}

export function createProgram(): Command {
	const program = new Command();
	program
		.name('quartu')
		.description(
			'Quartu CLI — the web registry from the terminal: set up local + HTTP (web) crons, sync, list/show/status, run history.'
		)
		.version(CLI_VERSION)
		.option('-c, --config <path>', 'config file (machine or project .quartu.json)')
		.option('--json', 'machine-readable JSON to stdout (progress to stderr)')
		.option('--quiet', 'suppress tables/progress, keep errors');

	// ---------- init ----------
	const initCmd = new Command('init')
		.description(
			'Write machine config (server URL, token, machine name); optionally scan the native scheduler'
		)
		.option('--server <url>', 'Quartu server base URL')
		.option('--token <token>', 'machine token')
		.option('--name <machineName>', 'machine name')
		.option(
			'--from <source>',
			'import source after init (task-scheduler on Windows; crontab on Linux/macOS)'
		)
		.option('--force', 'overwrite existing config')
		.option(OUT_OPTION, 'write machine config to this path instead of the default');
	addCommon(initCmd);
	initCmd.action(async (options: Record<string, string | boolean | undefined>, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const { ConfigError, defaultUserConfigPath, parseMachineConfig, writeMachineConfig } =
			await import('./config.js');
		try {
			const supportedFrom =
				process.platform === 'win32'
					? ['task-scheduler']
					: process.platform === 'linux' || process.platform === 'darwin'
						? ['crontab']
						: [];
			if (options.from !== undefined && !supportedFrom.includes(String(options.from))) {
				throw new ConfigError(
					`Unsupported --from source: ${String(options.from)} (supported on this platform: ${supportedFrom.join(', ') || 'none — scan/sync are unavailable here'})`
				);
			}
			const outPath = typeof options.out === 'string' ? options.out : undefined;
			const targetPath = outPath ?? (opts.config ? opts.config : defaultUserConfigPath());
			// If --out/--config points at an existing project file this is ambiguous; --out wins as machine path.
			if (existsSync(targetPath) && !options.force) {
				throw new ConfigError(`Config already exists at ${targetPath}. Use --force to overwrite.`);
			}
			const server = await promptMissing(
				'Server URL',
				typeof options.server === 'string' ? options.server : undefined
			);
			const token = await promptMissing(
				'Machine token',
				typeof options.token === 'string' ? options.token : undefined
			);
			const name = await promptMissing(
				'Machine name',
				typeof options.name === 'string' ? options.name : undefined
			);
			const missing = [
				server === undefined ? '--server' : null,
				token === undefined ? '--token' : null,
				name === undefined ? '--name' : null
			].filter((x): x is string => x !== null);
			if (missing.length > 0) {
				throw new ConfigError(
					`Missing required flag(s): ${missing.join(', ')}. Non-interactive runs must pass them explicitly.`
				);
			}
			const config = parseMachineConfig({
				serverUrl: server,
				token,
				machineName: name,
				cliVersion: CLI_VERSION
			});
			writeMachineConfig(targetPath, config);

			let scanSummary: { count: number } | null = null;
			if (options.from !== undefined) {
				const { scanNativeTasks } = await import('./scan-native.js');
				const jobs = await scanNativeTasks();
				scanSummary = { count: jobs.length };
			}

			const { runDoctor, formatDoctor } = await import('./doctor.js');
			const doctor = await runDoctor({ configPath: targetPath });

			if (opts.json) {
				printJson({
					ok: true,
					configPath: targetPath,
					machineName: config.machineName,
					serverUrl: config.serverUrl,
					scan: scanSummary,
					doctor: doctor.checks
				});
			} else {
				if (!opts.quiet) {
					process.stdout.write(`Wrote machine config to ${targetPath}\n`);
					if (scanSummary)
						process.stdout.write(`Scanned ${scanSummary.count} native-scheduler task(s).\n`);
					process.stdout.write(`${formatDoctor(doctor)}\n`);
				} else {
					info(opts, `Wrote machine config to ${targetPath}`);
				}
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(initCmd);

	// ---------- doctor ----------
	const doctorCmd = new Command('doctor').description(
		'One-screen environment verdict: Node, config, native scheduler, server, last sync'
	);
	addCommon(doctorCmd);
	doctorCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		try {
			const { runDoctor, formatDoctor, doctorExitCode } = await import('./doctor.js');
			const result = await runDoctor({ configPath: opts.config });
			if (opts.json) {
				printJson(result);
			} else if (!opts.quiet) {
				process.stdout.write(`${formatDoctor(result)}\n`);
			}
			process.exitCode = doctorExitCode(result);
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(doctorCmd);

	// ---------- scan ----------
	const scanCmd = new Command('scan')
		.description('Discover native-scheduler Quartu entries (read-only)')
		.option('--dry-run', 'accepted for symmetry; scan is already read-only');
	addCommon(scanCmd);
	scanCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		try {
			const { nativeSchedulerLabel, scanNativeTasks } = await import('./scan-native.js');
			info(opts, `Scanning ${nativeSchedulerLabel()}…`);
			const jobs = await scanNativeTasks();
			if (opts.json) {
				printJson({ count: jobs.length, jobs });
			} else if (!opts.quiet) {
				process.stdout.write(`${jobs.length} task(s) found\n`);
				for (const j of jobs) {
					process.stdout.write(
						`${pad(j.name, 40)} ${j.enabled ? 'enabled ' : 'disabled'} ${pad(j.cronExpr ?? '(non-cron)', 16)} next: ${j.nextRunAt ?? '-'}\n`
					);
				}
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(scanCmd);

	// ---------- sync ----------
	const syncCmd = new Command('sync')
		.description(
			'Heartbeat + push native-scheduler snapshot to the registry; saves local state on success'
		)
		.option('--dry-run', 'show diff vs last sync without calling the server');
	addCommon(syncCmd);
	syncCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const dryRun = cmd.opts<{ dryRun?: boolean }>().dryRun === true;
		try {
			const r = await performSync(opts, dryRun);
			if (dryRun) {
				if (opts.json) {
					printJson({ dryRun: true, diff: r.diff, scanned: r.scanned });
				} else if (!opts.quiet) {
					process.stdout.write(`Dry run — no server calls made.\n`);
					process.stdout.write(
						`  added:   ${r.diff.added.length}${r.diff.added.length ? ` (${r.diff.added.join(', ')})` : ''}\n`
					);
					process.stdout.write(
						`  changed: ${r.diff.changed.length}${r.diff.changed.length ? ` (${r.diff.changed.join(', ')})` : ''}\n`
					);
					process.stdout.write(
						`  removed: ${r.diff.removed.length}${r.diff.removed.length ? ` (${r.diff.removed.join(', ')})` : ''}\n`
					);
					process.stdout.write(`  unchanged: ${r.diff.unchanged}\n`);
				}
				return;
			}
			if (opts.json) {
				printJson({
					ok: true,
					machineId: r.machineId,
					accepted: r.accepted,
					jobIds: r.jobIds,
					diff: r.diff
				});
			} else if (!opts.quiet) {
				process.stdout.write(
					`Synced ${r.accepted} job(s) (machine ${r.machineId}). +${r.diff.added.length} ~${r.diff.changed.length} -${r.diff.removed.length} unchanged ${r.diff.unchanged}\n`
				);
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(syncCmd);

	// ---------- import-cloudflare ----------
	const importCloudCmd = new Command('import-cloudflare')
		.description(
			'Import Cloudflare Cron Trigger jobs from wrangler configs (wrangler.toml/.json/.jsonc)'
		)
		.argument('[paths...]', 'files or directories to scan (default: cwd)')
		.option('--dry-run', 'list found jobs without calling the server');
	addCommon(importCloudCmd);
	importCloudCmd.action(async (paths: string[], _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const dryRun = cmd.opts<{ dryRun?: boolean }>().dryRun === true;
		try {
			const { ConfigError, loadMachineConfig } = await import('./config.js');
			const { QuartuClient } = await import('./client.js');
			// Real runs need a machine config (exit 2 if missing, like sync); dry-runs don't.
			const config = dryRun ? null : loadMachineConfig(opts.config);
			const roots = paths.length > 0 ? paths : [process.cwd()];
			info(opts, `Scanning for wrangler configs in ${roots.join(', ')}…`);
			const { collectCloudflareJobs } = await import('./cloudflare.js');
			const { files, jobs } = collectCloudflareJobs(roots, (m) => {
				warn(opts, `Warning: ${m}`);
			});

			if (dryRun) {
				if (opts.json) {
					printJson({ dryRun: true, files, count: jobs.length, jobs });
				} else if (!opts.quiet) {
					process.stdout.write(
						`${jobs.length} Cloudflare cron job(s) found in ${files.length} wrangler config(s) [dry-run]\n`
					);
					for (const j of jobs) {
						process.stdout.write(`${pad(j.name, 32)} ${pad(j.cronExpr, 20)} ${j.nativeId}\n`);
					}
				}
				return;
			}

			if (!config) throw new ConfigError('No machine config loaded.');
			const client = new QuartuClient({ serverUrl: config.serverUrl, token: config.token });
			info(opts, `Syncing ${jobs.length} Cloudflare cron job(s)…`);
			const res = await client.syncCloud({ jobs });
			if (opts.json) {
				printJson({
					ok: true,
					dryRun: false,
					files,
					accepted: res.accepted,
					jobIds: res.jobIds,
					jobs
				});
			} else if (!opts.quiet) {
				process.stdout.write(
					`Synced ${res.accepted} Cloudflare cron job(s) (${files.length} config(s) scanned).\n`
				);
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(importCloudCmd);

	// ---------- list ----------
	const listCmd = new Command('list')
		.description(
			'List jobs: server registry by default (web /local + /cloud views); --offline = local project + snapshot'
		)
		.option('--local', 'local jobs only (server target=local; offline: local view)')
		.option(
			'--cloud',
			'cloud jobs incl. HTTP jobs (server targets cloud,http — the web /cloud view)'
		)
		.option('--http', 'HTTP (web cron) jobs only')
		.option(
			'--offline',
			'no server call: project .quartu.json jobs + last sync snapshot (works offline)'
		);
	addCommon(listCmd);
	listCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const local = cmd.opts<{
			local?: boolean;
			cloud?: boolean;
			http?: boolean;
			offline?: boolean;
		}>();
		try {
			// Light imports first (no Zod, no client): the no-config/no-project
			// path (`list --json` on a fresh machine — the bench case) must not
			// pay for config/client/state chunks it never uses.
			const { ConfigError } = await import('./paths.js');
			const chosen = [local.local, local.cloud, local.http].filter(Boolean).length;
			if (chosen > 1) {
				throw new ConfigError('Pass only one of --local, --cloud, --http.');
			}
			const targets: Array<'local' | 'cloud' | 'http'> | undefined = local.local
				? ['local']
				: local.cloud
					? ['cloud', 'http']
					: local.http
						? ['http']
						: undefined;

			const printLocal = async (): Promise<void> => {
				// Skip the Zod config chunk entirely when no project file can
				// exist, and the state chunk when there is no snapshot.
				const { findProjectConfigFile: findProject } = await import('./paths.js');
				const { defaultStatePath, loadState } = await import('./state.js');
				const hasProject = opts.config ? existsSync(opts.config) : findProject() !== null;
				const project = hasProject
					? (await import('./config.js')).loadProjectConfig(opts.config)
					: null;
				const state = existsSync(defaultStatePath()) ? loadState(defaultStatePath()) : null;
				interface Row {
					id: string;
					name: string;
					cron?: string | null;
					command: string;
					enabled?: boolean;
					source: string;
				}
				const rows: Row[] = [];
				const seen = new Set<string>();
				for (const j of project?.config.jobs ?? []) {
					rows.push({ id: j.id, name: j.name, cron: j.cron, command: j.cmd, source: 'project' });
					seen.add(j.id);
				}
				for (const j of Object.values(state?.jobs ?? {})) {
					if (seen.has(j.nativeId)) continue;
					rows.push({
						id: j.nativeId,
						name: j.name,
						cron: j.cronExpr,
						command: j.command ?? '',
						enabled: j.enabled,
						source: 'sync'
					});
				}
				if (opts.json) {
					printJson({ source: 'local', count: rows.length, jobs: rows });
				} else if (!opts.quiet) {
					if (rows.length === 0) {
						process.stdout.write(
							'No local jobs found. Run `quartu sync`, `quartu add`, or add a .quartu.json project config.\n'
						);
					} else {
						for (const r of rows) {
							process.stdout.write(
								`${pad(r.id, 44)} ${pad(r.name, 24)} ${r.enabled === false ? 'disabled' : 'enabled '} ${pad(r.cron ?? '-', 16)} ${r.command.slice(0, 60)}\n`
							);
						}
					}
				}
			};

			if (local.offline) {
				await printLocal();
				return;
			}
			// Light existence check first: with no machine config on disk the
			// Zod config chunk need not load at all (tryLoad would only throw).
			const { defaultUserConfigPath } = await import('./paths.js');
			const hasMachineConfig = opts.config
				? existsSync(opts.config)
				: existsSync(defaultUserConfigPath());
			const config = hasMachineConfig
				? (await import('./config.js')).tryLoadMachineConfig(opts.config)
				: null;
			if (!config) {
				warn(
					opts,
					'Warning: no machine config — showing local jobs only. Run `quartu init` to see the registry.'
				);
				await printLocal();
				return;
			}
			try {
				const { QuartuClient } = await import('./client.js');
				const client = new QuartuClient({ serverUrl: config.serverUrl, token: config.token });
				const { jobs } = await client.listJobs({ targets });
				if (opts.json) {
					printJson({ source: 'server', count: jobs.length, jobs });
				} else if (!opts.quiet) {
					if (jobs.length === 0) {
						process.stdout.write(
							'No jobs in the registry match. Run `quartu sync` or `quartu add-http`.\n'
						);
					} else {
						for (const j of jobs) process.stdout.write(`${formatRegistryJob(j)}\n`);
					}
				}
			} catch (e) {
				if (local.cloud || local.http) throw e;
				warn(opts, `Warning: registry unreachable (${errorMessage(e)}) — showing local jobs only.`);
				await printLocal();
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(listCmd);

	// ---------- run ----------
	const runCmd = new Command('run')
		.description('Execute a job locally, capture output, and report the run to the server')
		.argument('<id>', 'nativeId, project job id, or name')
		.option('--timeout <ms>', 'timeout in milliseconds (default 600000)', (v: string) => v)
		.option(
			'--trigger <trigger>',
			'run trigger reported to the server: manual or scheduled (default manual; install passes scheduled)'
		);
	addCommon(runCmd);
	runCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const { ConfigError, loadProjectConfig, tryLoadMachineConfig } = await import('./config.js');
		const { defaultStatePath, loadState } = await import('./state.js');
		const { QuartuClient } = await import('./client.js');
		const local = cmd.opts<{ timeout?: string; trigger?: string }>();
		let timeoutMs = 600_000;
		if (local.timeout !== undefined) {
			timeoutMs = Number(local.timeout);
			if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
				fail(opts, new ConfigError(`Invalid --timeout value: ${local.timeout}`));
			}
		}
		let trigger: 'manual' | 'scheduled' = 'manual';
		if (local.trigger !== undefined) {
			if (local.trigger !== 'manual' && local.trigger !== 'scheduled') {
				fail(
					opts,
					new ConfigError(
						`Invalid --trigger value: ${local.trigger} (expected manual or scheduled)`
					)
				);
			}
			trigger = local.trigger;
		}
		try {
			const project = loadProjectConfig(opts.config);
			const state = loadState(defaultStatePath());
			const { resolveRunJob, executeRun, jitterDelayMs, sleepMs } = await import('./run.js');
			const job = resolveRunJob(id, { projectJobs: project?.config.jobs ?? [], state });
			if (!job) {
				throw new ConfigError(
					`Job not found locally: ${id} (check .quartu.json or run \`quartu sync\` first)`
				);
			}
			if (trigger === 'scheduled' && (job.jitterSeconds ?? 0) > 0) {
				const delayMs = jitterDelayMs(job.jitterSeconds);
				if (delayMs > 0) {
					info(opts, `Jitter: delaying ${job.id} by ${delayMs / 1000}s…`);
					await sleepMs(delayMs);
				}
			}
			info(opts, `Running ${job.id}…`);
			const result = await executeRun(job, { timeoutMs });

			let reportError: string | null = null;
			let runId: string | null = null;
			const config = tryLoadMachineConfig(opts.config);
			if (config) {
				try {
					const client = new QuartuClient({ serverUrl: config.serverUrl, token: config.token });
					// Metadata-only report: exit code + timing, never stdout/stderr
					// (those are shown locally below and stay on this machine).
					const report = await client.postRun({
						nativeId: job.id,
						exitCode: result.exitCode,
						startedAt: result.startedAt,
						finishedAt: result.finishedAt,
						trigger
					});
					runId = report.runId;
				} catch (e) {
					reportError = errorMessage(e);
					warn(opts, `Warning: could not report run to server: ${reportError}`);
				}
			} else {
				warn(opts, 'Warning: no machine config found — run not reported to server.');
			}

			const failed = result.exitCode !== 0;
			if (opts.json) {
				printJson({
					id: job.id,
					name: job.name,
					exitCode: result.exitCode,
					signal: result.signal,
					timedOut: result.timedOut,
					trigger,
					startedAt: result.startedAt,
					finishedAt: result.finishedAt,
					stdout: result.stdout,
					stderr: result.stderr,
					runId,
					reportError
				});
			} else if (!opts.quiet) {
				if (result.stdout)
					process.stdout.write(result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`);
				if (result.stderr)
					process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
				process.stdout.write(
					failed
						? pc.red(
								`Job failed (exit ${result.exitCode}${result.timedOut ? ', timed out' : ''}).\n`
							)
						: pc.green('Job succeeded.\n')
				);
			}
			process.exitCode = failed ? 1 : 0;
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(runCmd);

	// ---------- install ----------
	const installCmd = new Command('install')
		.description('Create/replace a native Quartu scheduler entry that runs `quartu run <id>`')
		.argument('<id>', 'project job id, snapshot nativeId, or name')
		.option(
			CRON_OPTION,
			'schedule override (5-field cron; Windows subset or numeric crontab dialect)'
		)
		.option('--name <label>', 'native entry segment (default: job id)')
		.option('--dry-run', 'print the native install command/line without executing it');
	addCommon(installCmd);
	installCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const local = cmd.opts<{ cron?: string; name?: string; dryRun?: boolean }>();
		const dryRun = local.dryRun === true;
		try {
			const r = await performInstall(opts, { id, cron: local.cron, name: local.name, dryRun });
			if (dryRun) {
				if (opts.json) printJson({ dryRun: true, ...r });
				else if (!opts.quiet)
					process.stdout.write(`[dry-run] Would install ${r.taskName}:\n  ${r.command}\n`);
				return;
			}
			if (opts.json) printJson({ ok: true, dryRun: false, ...r });
			else if (!opts.quiet)
				process.stdout.write(
					`Installed ${r.taskName} (${r.cron})${r.verified ? '' : ' — see warning above'}.\n`
				);
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(installCmd);

	// ---------- uninstall ----------
	const uninstallCmd = new Command('uninstall')
		.description(
			'Delete only the Quartu-managed native scheduler entry created by `quartu install`'
		)
		.argument('<id>', 'job id (or installed entry segment) to remove')
		.option('--dry-run', 'print what would be removed without executing it');
	addCommon(uninstallCmd);
	uninstallCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const dryRun = cmd.opts<{ dryRun?: boolean }>().dryRun === true;
		try {
			const { taskName, command, args } = await performUninstall(opts, id, dryRun);
			if (dryRun) {
				if (opts.json) printJson({ dryRun: true, taskName, command, args });
				else if (!opts.quiet) process.stdout.write(`[dry-run] Would run: ${command}\n`);
				return;
			}
			if (opts.json) printJson({ ok: true, dryRun: false, taskName, command, args });
			else if (!opts.quiet) process.stdout.write(`Uninstalled ${taskName}.\n`);
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(uninstallCmd);

	// ---------- prune ----------
	const pruneCmd = new Command('prune')
		.description(
			'Remove stale entries (no longer in the native scheduler) from the local sync snapshot only'
		)
		.option('--dry-run', 'show stale entries without modifying state');
	addCommon(pruneCmd);
	pruneCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const dryRun = cmd.opts<{ dryRun?: boolean }>().dryRun === true;
		try {
			const { defaultStatePath, loadState, saveState } = await import('./state.js');
			const statePath = defaultStatePath();
			const state = loadState(statePath);
			if (!state || Object.keys(state.jobs).length === 0) {
				if (opts.json) printJson({ pruned: [], dryRun });
				else if (!opts.quiet) process.stdout.write('No local sync snapshot to prune.\n');
				return;
			}
			const { scanNativeTasks } = await import('./scan-native.js');
			const scanned = await scanNativeTasks();
			const present = new Set(scanned.map((j) => j.nativeId));
			const stale = Object.keys(state.jobs)
				.filter((id) => !present.has(id))
				.sort();

			if (!dryRun && stale.length > 0) {
				for (const id of stale) {
					Reflect.deleteProperty(state.jobs, id);
					Reflect.deleteProperty(state.jobIds, id);
				}
				saveState(state, statePath);
			}
			if (opts.json) {
				printJson({ pruned: stale, dryRun, remaining: Object.keys(state.jobs).length });
			} else if (!opts.quiet) {
				if (stale.length === 0)
					process.stdout.write('Snapshot is up to date — nothing to prune.\n');
				else
					process.stdout.write(
						`${dryRun ? '[dry-run] Would prune' : 'Pruned'} ${stale.length} stale entr${stale.length === 1 ? 'y' : 'ies'}: ${stale.join(', ')}\n`
					);
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(pruneCmd);

	// ---------- status (web overview) ----------
	const statusCmd = new Command('status')
		.description(
			'Registry overview like the web overview page: counts, failing jobs, upcoming, machines'
		)
		.option('--offline', 'summarise local project + snapshot only (no server call)');
	addCommon(statusCmd);
	statusCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const offline = cmd.opts<{ offline?: boolean }>().offline === true;
		try {
			// Stage imports like `list`: no Zod/client chunks until a config
			// or project file actually exists on disk (state is light).
			const { defaultStatePath, loadState } = await import('./state.js');
			const { defaultUserConfigPath, findProjectConfigFile } = await import('./paths.js');
			const hasMachineConfig = opts.config
				? existsSync(opts.config)
				: existsSync(defaultUserConfigPath());
			const config =
				offline || !hasMachineConfig
					? null
					: (await import('./config.js')).tryLoadMachineConfig(opts.config);
			if (!config) {
				if (!offline) warn(opts, 'Warning: no machine config — local summary only.');
				const hasProject = opts.config ? existsSync(opts.config) : findProjectConfigFile() !== null;
				const project = hasProject
					? (await import('./config.js')).loadProjectConfig(opts.config)
					: null;
				const state = existsSync(defaultStatePath()) ? loadState(defaultStatePath()) : null;
				const jobs = [
					...(project?.config.jobs ?? []).map((j) => ({ name: j.name, cron: j.cron })),
					...Object.values(state?.jobs ?? {}).map((j) => ({ name: j.name, cron: j.cronExpr }))
				];
				if (opts.json) printJson({ source: 'local', count: jobs.length, jobs });
				else if (!opts.quiet) {
					process.stdout.write(`Local jobs: ${jobs.length}\n`);
					for (const j of jobs) process.stdout.write(`  ${pad(j.name, 32)} ${j.cron ?? '-'}\n`);
					process.stdout.write(
						'Run `quartu init` + `quartu sync` for the full registry overview.\n'
					);
				}
				return;
			}
			const { QuartuClient, sparkline } = await import('./client.js');
			const client = new QuartuClient({ serverUrl: config.serverUrl, token: config.token });
			const [{ jobs }, { machines }, stats] = await Promise.all([
				client.listJobs(),
				client.listMachines(),
				client.getStats().catch(() => null)
			]);
			const localJobs = jobs.filter((j) => j.target === 'local');
			const cloudJobs = jobs.filter((j) => j.target !== 'local');
			const failed = jobs.filter((j) => j.enabled && j.lastStatus === 'failed');
			const upcoming = jobs
				.filter((j) => j.enabled && j.nextRunAt)
				.sort((a, b) => String(a.nextRunAt).localeCompare(String(b.nextRunAt)))
				.slice(0, 8);
			const onlineMachines = machines.filter((m) => m.online).length;
			const counts = {
				local: localJobs.length,
				cloud: cloudJobs.length,
				failed: failed.length,
				onlineMachines
			};
			if (opts.json) {
				printJson({ source: 'server', counts, failed, upcoming, machines, stats });
			} else if (!opts.quiet) {
				process.stdout.write(
					`Local jobs: ${counts.local} · Cloud/HTTP jobs: ${counts.cloud} · Failing now: ${counts.failed} · Machines online: ${onlineMachines}/${machines.length}\n`
				);
				if (stats) {
					const o = stats.overview;
					const rate = fmtRate(o.successRate);
					const avg = o.avgDurationMs === null ? '—' : `${fmtSeconds(o.avgDurationMs)} avg`;
					process.stdout.write(
						`Runs (last ${o.windowDays} days): ${o.runCount} · ${rate} success · ${avg}\n`
					);
					for (const line of seriesTrendLines(stats.series, sparkline)) {
						process.stdout.write(`${line}\n`);
					}
				}
				if (failed.length > 0) {
					process.stdout.write('\nNeeds attention:\n');
					for (const j of failed) process.stdout.write(`  ${formatRegistryJob(j)}\n`);
				}
				process.stdout.write('\nComing up:\n');
				if (upcoming.length === 0) process.stdout.write('  —\n');
				for (const j of upcoming) process.stdout.write(`  ${formatRegistryJob(j)}\n`);
				process.stdout.write('\nMachines:\n');
				if (machines.length === 0) process.stdout.write('  none registered yet\n');
				for (const m of machines) {
					process.stdout.write(
						`  ${pad(m.name, 24)} ${pad(m.os || '-', 16)} cli ${pad(m.cliVersion || '-', 10)} ${m.online ? 'online' : 'offline'} seen: ${fmtDate(m.lastSeenAt)}\n`
					);
				}
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(statusCmd);

	// ---------- machines ----------
	const machinesCmd = new Command('machines').description(
		'List registered machines (web overview/settings view)'
	);
	addCommon(machinesCmd);
	machinesCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		try {
			const client = await registryClient(opts);
			const { machines } = await client.listMachines();
			if (opts.json) {
				printJson({ count: machines.length, machines });
			} else if (!opts.quiet) {
				if (machines.length === 0)
					process.stdout.write('No machines registered. Run `quartu sync` on a machine.\n');
				for (const m of machines) {
					process.stdout.write(
						`${pad(m.name, 24)} ${pad(m.os || '-', 16)} cli ${pad(m.cliVersion || '-', 10)} ${m.online ? 'online' : 'offline'} last seen: ${fmtDate(m.lastSeenAt)}\n`
					);
				}
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(machinesCmd);

	// ---------- show ----------
	const showCmd = new Command('show')
		.description('Show one job like the web job page: definition, next runs, recent run history')
		.argument('<id>', 'server job id, nativeId, or name');
	addCommon(showCmd);
	showCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		try {
			const { ConfigError, loadProjectConfig, projectJobJitterSeconds, tryLoadMachineConfig } =
				await import('./config.js');
			const { defaultStatePath, loadState } = await import('./state.js');
			const { QuartuClient, REDACTED_HTTP_VALUE, sparkline } = await import('./client.js');
			const config = tryLoadMachineConfig(opts.config);
			if (config) {
				const client = new QuartuClient({ serverUrl: config.serverUrl, token: config.token });
				const resolved = await resolveServerJob(client, id);
				if (!resolved) throw new ConfigError(`Job not found in registry: ${id}`);
				const detail = await client.getJob(resolved.id);
				const j = detail.job;
				if (opts.json) {
					printJson(detail);
				} else if (!opts.quiet) {
					process.stdout.write(
						`${j.name} [${j.target}/${j.source}] ${j.enabled ? 'enabled' : 'disabled'}\n`
					);
					process.stdout.write(
						`  Schedule: ${j.cronExpr ?? j.nativeSchedule ?? '—'} (${j.timezone})\n`
					);
					if (j.jitterSeconds > 0) {
						process.stdout.write(`  Jitter: up to ${j.jitterSeconds}s random delay\n`);
					}
					process.stdout.write(
						`  ${j.target === 'http' ? 'URL' : 'Command'}: ${j.url ?? (j.commandFingerprint ? `withheld on ${j.machineName ?? 'your machine'} · sha256:${j.commandFingerprint.slice(0, 8)}…` : 'withheld — local only')}\n`
					);
					if (j.nativeId) process.stdout.write(`  Native ID: ${j.nativeId}\n`);
					if (j.target === 'http') {
						const displayMethod = withDefault(j.method, 'GET');
						process.stdout.write(`  Method: ${displayMethod}\n`);
						const status = withDefault<number | null>(j.expectedStatus, null);
						if (status !== null) process.stdout.write(`  Expected status: ${status}\n`);
						// Defensive redaction: server already masks the body; never print its content.
						if (j.bodySet || j.body) process.stdout.write(`  Body: set\n`);
						process.stdout.write(`  Timeout: ${j.timeoutMs / 1000}s\n`);
						const headerNames = Object.keys(withDefault(j.headers, {}));
						// Defensive redaction: server already masks values; never print them.
						if (headerNames.length > 0)
							process.stdout.write(
								`  Headers: ${headerNames.map((h) => `${h}: ${REDACTED_HTTP_VALUE}`).join(', ')}\n`
							);
						if (j.expectBodyPrefix)
							process.stdout.write(`  Expect body prefix: ${j.expectBodyPrefix}\n`);
					}
					process.stdout.write(`  Machine: ${j.machineName ?? '— (cloud)'}\n`);
					process.stdout.write(
						`  Last status: ${j.lastStatus ?? 'unknown'} · Last run: ${fmtDate(j.lastRunAt)}\n`
					);
					if (detail.stats) {
						const s = detail.stats;
						const rate = fmtRate(s.successRate);
						const avg = fmtSeconds(s.avgDurationMs);
						const max = fmtSeconds(s.maxDurationMs);
						process.stdout.write(
							`  Runs (last ${s.windowDays} days): ${s.runCount} · ${rate} success · avg ${avg} · max ${max}\n`
						);
					}
					for (const line of seriesTrendLines(detail.series, sparkline)) {
						process.stdout.write(`  ${line}\n`);
					}
					process.stdout.write(
						`  Next run: ${j.enabled ? fmtDate(j.nextRunAt) : '— (disabled)'}\n`
					);
					if (detail.previews.length > 0) {
						process.stdout.write('  Upcoming:\n');
						for (const p of detail.previews) process.stdout.write(`    ${fmtDate(p)}\n`);
					}
					process.stdout.write('  Run history:\n');
					if (detail.runs.length === 0) process.stdout.write('    no runs recorded yet\n');
					for (const r of detail.runs) {
						process.stdout.write(
							`    ${fmtDate(r.startedAt)}  exit ${r.exitCode ?? '—'}  ${r.trigger}${r.stdout ? `\n${r.stdout}` : ''}${r.stderr ? `\n${r.stderr}` : ''}\n`
						);
					}
				}
				return;
			}
			// Offline fallback: project/snapshot definition (no run history server-side).
			const project = loadProjectConfig(opts.config);
			const state = loadState(defaultStatePath());
			const pj = (project?.config.jobs ?? []).find((j) => j.id === id || j.name === id);
			const sj = state
				? Object.values(state.jobs).find((j) => j.nativeId === id || j.name === id)
				: undefined;
			const job = pj ?? sj;
			if (!job)
				throw new ConfigError(
					`Job not found locally: ${id} (run \`quartu init\` to query the registry)`
				);
			if (opts.json) {
				printJson({
					source: 'local',
					job: pj ? { id: pj.id, name: pj.name, cron: pj.cron, command: pj.cmd } : sj
				});
			} else if (!opts.quiet) {
				process.stdout.write(`${job.name}\n`);
				process.stdout.write(`  Schedule: ${pj ? pj.cron : (sj?.cronExpr ?? '—')}\n`);
				const jitter = pj ? projectJobJitterSeconds(pj) : (sj?.jitterSeconds ?? 0);
				if (jitter > 0) process.stdout.write(`  Jitter: up to ${jitter}s on scheduled runs\n`);
				process.stdout.write(`  Command: ${pj ? pj.cmd : (sj?.command ?? 'withheld')}\n`);
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(showCmd);

	// ---------- runs ----------
	const runsCmd = new Command('runs')
		.description('Recent run history from the registry (web /runs view)')
		.option('--job <ref>', 'only runs for this job (server id, nativeId, or name)')
		.option('--limit <n>', 'max runs to show (default 50, max 200)');
	addCommon(runsCmd);
	runsCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const local = cmd.opts<{ job?: string; limit?: string }>();
		try {
			const { ConfigError } = await import('./config.js');
			let limit = 50;
			if (local.limit !== undefined) {
				limit = Number(local.limit);
				if (!Number.isInteger(limit) || limit < 1)
					throw new ConfigError(`Invalid --limit value: ${local.limit}`);
			}
			const client = await registryClient(opts);
			let jobId: string | undefined;
			if (local.job) {
				const resolved = await resolveServerJob(client, local.job);
				if (!resolved) throw new ConfigError(`Job not found in registry: ${local.job}`);
				jobId = resolved.id;
			}
			const { runs } = await client.listRuns({ jobId, limit });
			if (opts.json) {
				printJson({ count: runs.length, runs });
			} else if (!opts.quiet) {
				if (runs.length === 0) process.stdout.write('No runs recorded yet.\n');
				for (const r of runs) {
					process.stdout.write(
						`${pad(r.jobName || r.jobId, 28)} ${fmtDate(r.startedAt)}  exit ${r.exitCode ?? '—'}  ${r.trigger}\n`
					);
				}
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(runsCmd);

	// ---------- add (local project job) ----------
	const addCmd = new Command('add')
		.description('Add a local job to .quartu.json (create it if needed), optionally install + sync')
		.argument('<id>', 'project job id')
		.requiredOption(
			CRON_OPTION,
			'cron expression: 5 fields (minute hour dom month dow), JAN–DEC/SUN–SAT names, @daily/@weekly aliases, ?/L/W/# supported (e.g. "0 3 * * MON-FRI")'
		)
		.requiredOption('--cmd <command>', 'command to run locally')
		.option('--name <label>', 'display name (default: id)')
		.option('--cwd <path>', 'working directory for the job')
		.option(
			'--env <key=value...>',
			'environment entry, repeatable',
			(v: string, prev?: string[]) => [...(prev ?? []), v]
		)
		.option('--jitter <seconds>', 'random delay before each scheduled run, 0–300 (default 0)')
		.option('--install', 'also create the native Quartu scheduler entry for this job')
		.option('--sync', 'also sync to the registry after adding/installing')
		.option('--force', 'overwrite an existing job with this id')
		.option(
			OUT_OPTION,
			'project config path (default: .quartu.json walked up from cwd, else ./ .quartu.json)'
		);
	addCommon(addCmd);
	addCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const local = cmd.opts<{
			cron: string;
			cmd: string;
			name?: string;
			cwd?: string;
			env?: string[];
			jitter?: string;
			install?: boolean;
			sync?: boolean;
			force?: boolean;
			out?: string;
		}>();
		try {
			const { ConfigError, defaultProjectConfigPath, upsertProjectJob } =
				await import('./config.js');
			const { cronValidationError } = await import('./cron.js');
			const cronError = cronValidationError(local.cron);
			if (cronError) {
				throw new ConfigError(`Invalid cron expression: ${local.cron} — ${cronError}`);
			}
			const env: Record<string, string> = {};
			for (const entry of local.env ?? []) {
				const eq = entry.indexOf('=');
				if (eq <= 0) throw new ConfigError(`Invalid --env entry "${entry}" (expected KEY=value)`);
				env[entry.slice(0, eq)] = entry.slice(eq + 1);
			}
			const path = local.out ?? defaultProjectConfigPath();
			const { parseJitterFlag } = await import('./client.js');
			const jitterSeconds = parseJitterFlag(local.jitter);
			const job: ProjectJob = {
				id,
				name: local.name ?? id,
				cron: local.cron,
				cmd: local.cmd,
				...(local.cwd !== undefined ? { cwd: local.cwd } : {}),
				...(Object.keys(env).length > 0 ? { env } : {}),
				...(jitterSeconds !== undefined ? { jitterSeconds } : {})
			};
			const { replaced } = upsertProjectJob(path, job, { replace: local.force === true });
			info(opts, `${replaced ? 'Updated' : 'Added'} job ${id} in ${path}`);

			let installed: InstallSummary | null = null;
			if (local.install) {
				// Resolve through the just-written file even when cwd differs.
				installed = await performInstall({ ...opts, config: path }, { id, dryRun: false });
			}
			let syncSummary: SyncSummary | null = null;
			if (local.sync) {
				// --out lives outside the walked-up project file; point sync at it
				// (loadMachineConfig falls back to the user config for project files).
				syncSummary = await performSync(local.out ? { ...opts, config: path } : opts, false);
			}
			if (opts.json) {
				printJson({ ok: true, job, projectPath: path, replaced, installed, sync: syncSummary });
			} else if (!opts.quiet) {
				process.stdout.write(
					`${replaced ? 'Updated' : 'Added'} ${id} (${local.cron}) in ${path}\n`
				);
				if (installed) process.stdout.write(`Installed ${installed.taskName}.\n`);
				if (syncSummary) process.stdout.write(`Synced ${syncSummary.accepted} job(s).\n`);
				if (!local.install && !local.sync)
					process.stdout.write('Run `quartu install <id>` and/or `quartu sync` to activate it.\n');
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(addCmd);

	// ---------- add-http (web cron job) ----------
	const addHttpCmd = new Command('add-http')
		.description(
			'Create/upsert an HTTP (web) cron job in the registry by name — CLI twin of the web /cloud form; fired by the quartu-cron Worker'
		)
		.alias('create-http')
		.argument('<name>', 'job name (same-name jobs are updated in place, never duplicated)')
		.requiredOption('--url <url>', 'http(s) URL to fetch on schedule')
		.requiredOption(
			CRON_OPTION,
			'cron expression: 5 fields (minute hour dom month dow), JAN–DEC/SUN–SAT names, @daily/@weekly aliases, ?/L/W/# supported'
		)
		.option('--timezone <tz>', 'IANA timezone (default UTC)')
		.option(
			'--header <name:value>',
			'request header, repeatable; ${QUARTU_*} in values is env-expanded locally (https URLs only)',
			(v: string, prev?: string[]) => [...(prev ?? []), v]
		)
		.option('--timeout <seconds>', 'per-run fetch timeout in seconds, 1–300 (default 60)')
		.option('--jitter <seconds>', 'random delay before each scheduled fire, 0–300 (default 0)')
		.option('--method <method>', 'HTTP method: GET, POST, PUT, PATCH, DELETE or HEAD (default GET)')
		.option(
			'--body <text>',
			'request body sent as-is (POST/PUT/PATCH/DELETE, https only, max 16 KiB); ${QUARTU_*} is env-expanded locally. Set Content-Type with --header'
		)
		.option('--data <text>', 'alias for --body')
		.option(
			'--expect-status <code>',
			'exact response status that counts as success, 100–599 (default: any 2xx/3xx)'
		)
		.option(
			'--expect-body-prefix <text>',
			'run fails unless the trimmed response body starts with this text'
		)
		.option(
			'--if-not-exists',
			'if a job with this name exists, return it unchanged instead of updating'
		)
		.option('--disabled', 'create disabled (web form creates enabled)');
	addCommon(addHttpCmd);
	addHttpCmd.action(async (name: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const local = cmd.opts<{
			url: string;
			cron: string;
			timezone?: string;
			header?: string[];
			timeout?: string;
			jitter?: string;
			method?: string;
			body?: string;
			data?: string;
			expectStatus?: string;
			expectBodyPrefix?: string;
			ifNotExists?: boolean;
			disabled?: boolean;
		}>();
		try {
			const { ConfigError } = await import('./config.js');
			const { cronValidationError, isValidTimeZone } = await import('./cron.js');
			const {
				HTTP_TIMEOUT_MAX_MS,
				HTTP_TIMEOUT_MIN_MS,
				parseExpectStatusFlag,
				parseHeaderFlags,
				parseHttpBodyFlag,
				parseHttpMethodFlag,
				parseJitterFlag
			} = await import('./client.js');
			const cronError = cronValidationError(local.cron);
			if (cronError) throw new ConfigError(`Invalid cron expression: ${local.cron} — ${cronError}`);
			const timezone = local.timezone ?? 'UTC';
			if (!isValidTimeZone(timezone)) throw new ConfigError(`Unknown timezone: ${timezone}`);
			let url: URL;
			try {
				url = new URL(local.url);
				if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
			} catch {
				throw new ConfigError('Enter a valid http(s) URL.');
			}
			const headers = parseHeaderFlags(local.header ?? []);
			if (Object.keys(headers).length > 0 && url.protocol !== 'https:') {
				throw new ConfigError(
					'Jobs with headers require an https:// URL (header values may be secrets).'
				);
			}
			const method = parseHttpMethodFlag(local.method) ?? 'GET';
			const body = parseHttpBodyFlag(local.body ?? local.data);
			if (body !== undefined && body !== '' && (method === 'GET' || method === 'HEAD')) {
				throw new ConfigError(
					'GET and HEAD requests cannot have a body — use --method POST, PUT, PATCH or DELETE.'
				);
			}
			if (body !== undefined && body !== '' && url.protocol !== 'https:') {
				throw new ConfigError(
					'Jobs with a request body require an https:// URL (bodies may be secrets).'
				);
			}
			const expectedStatus = parseExpectStatusFlag(local.expectStatus);
			const jitterSeconds = parseJitterFlag(local.jitter);
			let timeoutSeconds: number | undefined;
			if (local.timeout !== undefined) {
				timeoutSeconds = Number(local.timeout);
				const minSeconds = HTTP_TIMEOUT_MIN_MS / 1000;
				const maxSeconds = HTTP_TIMEOUT_MAX_MS / 1000;
				if (
					!Number.isFinite(timeoutSeconds) ||
					timeoutSeconds < minSeconds ||
					timeoutSeconds > maxSeconds
				) {
					throw new ConfigError(
						`Invalid --timeout value: ${local.timeout} (expected ${minSeconds}–${maxSeconds} seconds)`
					);
				}
			}
			const client = await registryClient(opts);
			const { job, created } = await client.createHttpJob({
				name,
				url: url.toString(),
				cronExpr: local.cron,
				timezone,
				headers,
				...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}),
				method,
				...(body !== undefined ? { body } : {}),
				...(expectedStatus !== undefined ? { expectedStatus } : {}),
				...(jitterSeconds !== undefined ? { jitterSeconds } : {}),
				...(local.expectBodyPrefix !== undefined
					? { expectBodyPrefix: local.expectBodyPrefix }
					: {}),
				ifNotExists: local.ifNotExists === true,
				enabled: local.disabled !== true
			});
			if (opts.json) {
				printJson({ ok: true, created, job });
			} else if (!opts.quiet) {
				const headerNote =
					Object.keys(headers).length > 0 ? ` headers:[${Object.keys(headers).join(',')}]` : '';
				// Server reads redact the body; only ever report that one is set.
				const bodyNote = job.bodySet || job.body ? ' body:set' : '';
				const expectedStatus = withDefault<number | null>(job.expectedStatus, null);
				const expectStatusNote = expectedStatus !== null ? ` expect-status:${expectedStatus}` : '';
				const jitterNote = job.jitterSeconds > 0 ? ` jitter:${job.jitterSeconds}s` : '';
				const responseMethod = withDefault(job.method, method);
				process.stdout.write(
					`${created ? 'Created' : 'Updated'} HTTP job ${job.name} (${responseMethod} ${job.cronExpr} ${job.timezone} → ${job.url}) timeout ${job.timeoutMs / 1000}s${headerNote}${bodyNote}${expectStatusNote}${jitterNote} id ${job.id}\n`
				);
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(addHttpCmd);

	// ---------- enable / disable (web toggle) ----------
	async function setEnabled(opts: GlobalOpts, ref: string, enabled: boolean): Promise<void> {
		const { ConfigError } = await import('./config.js');
		const client = await registryClient(opts);
		const resolved = await resolveServerJob(client, ref);
		if (!resolved) throw new ConfigError(`Job not found in registry: ${ref}`);
		const { job } = await client.patchJob(resolved.id, { enabled });
		if (opts.json) {
			printJson({ ok: true, job });
		} else if (!opts.quiet) {
			process.stdout.write(`${job.name} ${job.enabled ? 'enabled' : 'disabled'}.\n`);
			if (job.target === 'local') {
				process.stdout.write(
					'Note: registry flag only (like the web) — the native scheduler entry is changed by `quartu install/uninstall`.\n'
				);
			}
		}
	}
	const enableCmd = new Command('enable')
		.description('Enable a registry job (web toggle; server id, nativeId, or name)')
		.argument('<id>', 'job reference');
	addCommon(enableCmd);
	enableCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		try {
			await setEnabled(opts, id, true);
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(enableCmd);

	const disableCmd = new Command('disable')
		.description('Disable a registry job (web toggle; server id, nativeId, or name)')
		.argument('<id>', 'job reference');
	addCommon(disableCmd);
	disableCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		try {
			await setEnabled(opts, id, false);
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(disableCmd);

	// ---------- delete ----------
	const deleteCmd = new Command('delete')
		.description(
			'Delete a job: HTTP/registry jobs via the server; local project jobs from .quartu.json (--uninstall also removes the Quartu scheduler entry)'
		)
		.alias('rm')
		.argument('<id>', 'server id, nativeId, project id, or name')
		.option(
			'--uninstall',
			'with a local project job: also delete its Quartu-managed native scheduler entry'
		)
		.option(
			'--force',
			'delete even an imported local/cloud registry row (it reappears on next sync/import)'
		)
		.option('--dry-run', 'print what would be deleted without changing anything');
	addCommon(deleteCmd);
	deleteCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const local = cmd.opts<{ uninstall?: boolean; force?: boolean; dryRun?: boolean }>();
		const dryRun = local.dryRun === true;
		try {
			const { ConfigError, loadProjectConfig, removeProjectJob, tryLoadMachineConfig } =
				await import('./config.js');
			const { QuartuClient } = await import('./client.js');
			const project = loadProjectConfig(opts.config);
			const projectJob = (project?.config.jobs ?? []).find((j) => j.id === id || j.name === id);
			const config = tryLoadMachineConfig(opts.config);
			const client = config
				? new QuartuClient({ serverUrl: config.serverUrl, token: config.token })
				: null;
			const serverJob = client ? await resolveServerJob(client, id) : null;

			// Local project job: remove the definition (next sync prunes the row).
			if (projectJob && project && local.force !== true) {
				if (dryRun) {
					if (opts.json)
						printJson({
							dryRun: true,
							kind: 'project',
							id: projectJob.id,
							path: project.path,
							uninstall: local.uninstall === true
						});
					else if (!opts.quiet)
						process.stdout.write(
							`[dry-run] Would remove ${projectJob.id} from ${project.path}${local.uninstall ? ` and uninstall its Quartu scheduler entry` : ''}.\n`
						);
					return;
				}
				removeProjectJob(project.path, projectJob.id);
				info(opts, `Removed ${projectJob.id} from ${project.path}`);
				let uninstalled = false;
				if (local.uninstall) {
					await performUninstall(opts, projectJob.id, false);
					uninstalled = true;
				}
				if (opts.json)
					printJson({
						ok: true,
						kind: 'project',
						id: projectJob.id,
						path: project.path,
						uninstalled
					});
				else if (!opts.quiet) {
					process.stdout.write(
						`Removed ${projectJob.id} from ${project.path}${uninstalled ? ' and uninstalled its scheduled task' : ''}.\n`
					);
					if (serverJob) process.stdout.write('Run `quartu sync` to prune its registry row.\n');
				}
				return;
			}

			if (!serverJob) {
				// --force + project job + no registry row: just remove the definition.
				if (projectJob && project && local.force === true) {
					if (!dryRun) removeProjectJob(project.path, projectJob.id);
					if (opts.json)
						printJson({
							ok: !dryRun,
							dryRun,
							kind: 'project',
							id: projectJob.id,
							path: project.path
						});
					else if (!opts.quiet)
						process.stdout.write(
							`${dryRun ? '[dry-run] Would remove' : 'Removed'} ${projectJob.id} from ${project.path}.\n`
						);
					return;
				}
				throw new ConfigError(`Job not found: ${id}`);
			}
			if (serverJob.target === 'local' && local.force !== true) {
				throw new ConfigError(
					`Refusing to delete imported local job ${serverJob.name} from the registry: it would reappear on next sync. ` +
						'Remove the native task (Task Scheduler / `quartu uninstall <id>`) or the project job, then `quartu sync`. Pass --force to delete the registry row anyway.'
				);
			}
			if (dryRun) {
				if (opts.json) printJson({ dryRun: true, kind: 'server', job: serverJob });
				else if (!opts.quiet)
					process.stdout.write(
						`[dry-run] Would delete registry job ${serverJob.name} (${serverJob.id}).\n`
					);
				return;
			}
			if (!client) throw new ConfigError('No machine config loaded.');
			await client.deleteJob(serverJob.id);
			if (opts.json)
				printJson({ ok: true, kind: 'server', deleted: serverJob.id, name: serverJob.name });
			else if (!opts.quiet) process.stdout.write(`Deleted ${serverJob.name} (${serverJob.id}).\n`);
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(deleteCmd);

	// ---------- export / import (registry backup) ----------
	const exportCmd = new Command('export')
		.description(
			'Export the registry as versioned JSON (header values, commands, tokens never included)'
		)
		.option(OUT_OPTION, 'write to this file instead of stdout');
	addCommon(exportCmd);
	exportCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const local = cmd.opts<{ out?: string }>();
		try {
			const { serializeExport, parseExportFile } = await import('./registry-transfer.js');
			const client = await registryClient(opts);
			const doc = await client.exportRegistry();
			// Round-trip through the parser so the file on disk is normalised
			// and defensively redacted (header names only, version checked).
			const text = serializeExport(parseExportFile(JSON.stringify(doc)));
			if (local.out) {
				writeFileSync(local.out, text, 'utf8');
				if (opts.json)
					printJson({
						ok: true,
						out: local.out,
						version: doc.version,
						jobs: doc.jobs.length,
						machines: doc.machines.length
					});
				else if (!opts.quiet)
					process.stdout.write(
						`Exported ${doc.jobs.length} job(s) and ${doc.machines.length} machine(s) to ${local.out}\n`
					);
			} else {
				process.stdout.write(text);
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(exportCmd);

	const importCmd = new Command('import')
		.description(
			'Import an export file: recreate HTTP jobs by name; local/cloud rows are reported skipped'
		)
		.argument('<path>', 'export JSON file written by `quartu export`')
		.option('--dry-run', 'show what would be imported/skipped without calling the server');
	addCommon(importCmd);
	importCmd.action(async (path: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const dryRun = cmd.opts<{ dryRun?: boolean }>().dryRun === true;
		try {
			const { ConfigError } = await import('./config.js');
			const { parseExportFile, planImport, importExport } = await import('./registry-transfer.js');
			if (!existsSync(path)) throw new ConfigError(`Export file not found: ${path}`);
			const data = parseExportFile(readFileSync(path, 'utf8'));
			if (dryRun) {
				const plan = planImport(data);
				if (opts.json) printJson({ dryRun: true, ...plan });
				else if (!opts.quiet) {
					process.stdout.write(
						`[dry-run] Would import ${plan.httpJobs.length} HTTP job(s): ${plan.httpJobs.map((j) => j.name).join(', ') || '—'}\n`
					);
					for (const s of plan.skipped)
						process.stdout.write(`  skipped ${s.target} job ${s.name}: ${s.reason}\n`);
				}
				return;
			}
			const client = await registryClient(opts);
			const result = await importExport(client, data);
			if (opts.json) {
				printJson({ ok: true, ...result });
			} else if (!opts.quiet) {
				process.stdout.write(
					`Imported ${result.created.length} created, ${result.updated.length} updated, ${result.skipped.length} skipped.\n`
				);
				for (const name of result.created) process.stdout.write(`  created ${name}\n`);
				for (const name of result.updated) process.stdout.write(`  updated ${name}\n`);
				for (const s of result.skipped)
					process.stdout.write(`  skipped ${s.target} job ${s.name}: ${s.reason}\n`);
				if (result.headerNamesOnly.length > 0)
					process.stdout.write(
						`Note: header values and request bodies are never exported — re-supply them for: ${result.headerNamesOnly.join(', ')}\n`
					);
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(importCmd);

	return program;
}

export async function main(): Promise<void> {
	await createProgram().parseAsync(process.argv);
}

/**
 * Entry wrapper used by cli.ts: preserves the historical top-level error
 * behaviour (red `Error: …` on stderr + mapped exit code) for failures
 * that escape individual actions.
 */
export async function runMain(): Promise<void> {
	try {
		await main();
	} catch (e: unknown) {
		process.stderr.write(`${pc.red(`Error: ${errorMessage(e)}`)}\n`);
		process.exit(exitCodeForError(e));
	}
}
