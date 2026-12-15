import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { Command } from 'commander';
import pc from 'picocolors';
// Only the version is imported statically: config (Zod), client and state
// load lazily inside each action, so `--version`/`--help` never pay for them
// (see scripts/cli-bench.mjs). Error helpers below duck-type on `name`
// (ConfigError/QuartuApiError) instead of instanceof for the same reason.
import { CLI_VERSION } from './version.js';
import type { StateJobSnapshot } from './state.js';

interface GlobalOpts {
	config?: string;
	json?: boolean;
	quiet?: boolean;
}

function mergedOpts(cmd: Command): GlobalOpts {
	const g = cmd.optsWithGlobals() as GlobalOpts;
	const local = cmd.opts() as GlobalOpts;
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
	// schtasks failures (incl. uninstall of a task that is not found) are
	// tool/check failures -> 1; usage/config problems above stay 2.
	if (name === 'SchtasksError') return 1;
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

async function main(): Promise<void> {
	const program = new Command();
	program
		.name('quartu')
		.description('Quartu CLI — discover local cron jobs and sync them to your Quartu registry.')
		.version(CLI_VERSION)
		.option('-c, --config <path>', 'config file (machine or project .quartu.json)')
		.option('--json', 'machine-readable JSON to stdout (progress to stderr)')
		.option('--quiet', 'suppress tables/progress, keep errors');

	// ---------- init ----------
	const initCmd = new Command('init')
		.description(
			'Write machine config (server URL, token, machine name); optionally scan Task Scheduler'
		)
		.option('--server <url>', 'Quartu server base URL')
		.option('--token <token>', 'machine token')
		.option('--name <machineName>', 'machine name')
		.option('--from <source>', 'import source after init (task-scheduler)')
		.option('--force', 'overwrite existing config')
		.option('--out <path>', 'write machine config to this path instead of the default');
	addCommon(initCmd);
	initCmd.action(async (options: Record<string, string | boolean | undefined>, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const { ConfigError, defaultUserConfigPath, parseMachineConfig, writeMachineConfig } =
			await import('./config.js');
		try {
			if (options.from !== undefined && options.from !== 'task-scheduler') {
				throw new ConfigError(
					`Unsupported --from source: ${String(options.from)} (supported: task-scheduler)`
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
			if (options.from === 'task-scheduler') {
				const { scanWindowsTasks } = await import('./scan-windows.js');
				const jobs = await scanWindowsTasks();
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
						process.stdout.write(`Scanned ${scanSummary.count} Task Scheduler task(s).\n`);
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
		'One-screen environment verdict: Node, config, schtasks, server, last sync'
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
		.description('Discover Windows Task Scheduler tasks (read-only)')
		.option('--dry-run', 'accepted for symmetry; scan is already read-only');
	addCommon(scanCmd);
	scanCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		try {
			info(opts, 'Scanning Task Scheduler…');
			const { scanWindowsTasks } = await import('./scan-windows.js');
			const jobs = await scanWindowsTasks();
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
			'Heartbeat + push Task Scheduler snapshot to the registry; saves local state on success'
		)
		.option('--dry-run', 'show diff vs last sync without calling the server');
	addCommon(syncCmd);
	syncCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const dryRun = (cmd.opts() as { dryRun?: boolean }).dryRun === true;
		try {
			const { loadMachineConfig, loadProjectConfig } = await import('./config.js');
			const { commandFingerprint, QuartuClient, heartbeatPayload } = await import('./client.js');
			const { defaultStatePath, diffJobs, loadState, saveState, snapshotState } =
				await import('./state.js');
			const config = loadMachineConfig(opts.config);
			info(opts, 'Scanning Task Scheduler (opt-in \\Quartu\\ tasks only)…');
			const { scanWindowsTasks, toSyncJob, localTimeZone } = await import('./scan-windows.js');
			const scannedTasks = await scanWindowsTasks();
			// Project jobs (.quartu.json) are opt-in definitions too: sync them
			// unless an installed \Quartu\ wrapper task already covers them.
			const project = loadProjectConfig(opts.config);
			const covered = new Set(scannedTasks.flatMap((j) => [j.nativeId, j.name]));
			// Local snapshot keeps plaintext commands (state.json only, for
			// `quartu run`); the wire payload is built from it by stripping
			// `command` and keeping only its fingerprint — see below.
			const localJobs: StateJobSnapshot[] = [
				...scannedTasks.map((t) => ({ ...toSyncJob(t), command: t.command })),
				...(project?.config.jobs ?? [])
					.filter((j) => !covered.has(j.id) && !covered.has(j.name))
					.map((j) => ({
						nativeId: j.id,
						name: j.name,
						cronExpr: j.cron,
						timezone: localTimeZone(),
						commandFingerprint: commandFingerprint(j.cmd),
						command: j.cmd,
						enabled: true,
						source: 'imported' as const,
						target: 'local' as const,
						nextRunAt: null,
						lastStatus: null
					}))
			];
			// Metadata-only upload: `command` never leaves this machine.
			const scanned = localJobs.map(({ command: localCommand, ...wire }) => ({
				...wire,
				commandFingerprint:
					wire.commandFingerprint ??
					(localCommand ? commandFingerprint(localCommand) : null)
			}));
			const statePath = defaultStatePath();
			const prev = loadState(statePath);
			const diff = diffJobs(prev, localJobs);

			if (dryRun) {
				if (opts.json) {
					printJson({ dryRun: true, diff, scanned: scanned.length });
				} else if (!opts.quiet) {
					process.stdout.write(`Dry run — no server calls made.\n`);
					process.stdout.write(
						`  added:   ${diff.added.length}${diff.added.length ? ` (${diff.added.join(', ')})` : ''}\n`
					);
					process.stdout.write(
						`  changed: ${diff.changed.length}${diff.changed.length ? ` (${diff.changed.join(', ')})` : ''}\n`
					);
					process.stdout.write(
						`  removed: ${diff.removed.length}${diff.removed.length ? ` (${diff.removed.join(', ')})` : ''}\n`
					);
					process.stdout.write(`  unchanged: ${diff.unchanged}\n`);
				}
				return;
			}

			const client = new QuartuClient({ serverUrl: config.serverUrl, token: config.token });
			const machine = heartbeatPayload(config.machineName);
			info(opts, 'Sending heartbeat…');
			const hb = await client.heartbeat(machine);
			info(opts, `Syncing ${scanned.length} job(s)…`);
			const res = await client.sync({ machine, jobs: scanned });

			const newState = snapshotState(localJobs, {
				machineId: res.machineId || hb.machineId,
				jobIds: res.jobIds ?? {},
				serverUrl: config.serverUrl
			});
			saveState(newState, statePath);

			if (opts.json) {
				printJson({
					ok: true,
					machineId: res.machineId,
					accepted: res.accepted,
					jobIds: res.jobIds,
					diff
				});
			} else if (!opts.quiet) {
				process.stdout.write(
					`Synced ${res.accepted} job(s) (machine ${res.machineId}). +${diff.added.length} ~${diff.changed.length} -${diff.removed.length} unchanged ${diff.unchanged}\n`
				);
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(syncCmd);

	// ---------- import-cloudflare ----------
	const importCloudCmd = new Command('import-cloudflare')
		.description('Import Cloudflare Cron Trigger jobs from wrangler configs (wrangler.toml/.json/.jsonc)')
		.argument('[paths...]', 'files or directories to scan (default: cwd)')
		.option('--dry-run', 'list found jobs without calling the server');
	addCommon(importCloudCmd);
	importCloudCmd.action(async (paths: string[], _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const dryRun = (cmd.opts() as { dryRun?: boolean }).dryRun === true;
		try {
			const { ConfigError, loadMachineConfig } = await import('./config.js');
			const { QuartuClient } = await import('./client.js');
			// Real runs need a machine config (exit 2 if missing, like sync); dry-runs don't.
			const config = dryRun ? null : loadMachineConfig(opts.config);
			const roots = paths.length > 0 ? paths : [process.cwd()];
			info(opts, `Scanning for wrangler configs in ${roots.join(', ')}…`);
			const { collectCloudflareJobs } = await import('./cloudflare.js');
			const { files, jobs } = collectCloudflareJobs(roots, (m) => warn(opts, `Warning: ${m}`));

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
				printJson({ ok: true, dryRun: false, files, accepted: res.accepted, jobIds: res.jobIds, jobs });
			} else if (!opts.quiet) {
				process.stdout.write(`Synced ${res.accepted} Cloudflare cron job(s) (${files.length} config(s) scanned).\n`);
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(importCloudCmd);

	// ---------- list ----------
	const listCmd = new Command('list')
		.description('List jobs from project config + last sync snapshot (local, works offline)')
		.option('--local', 'local jobs only (the default in v1)');
	addCommon(listCmd);
	listCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		try {
			const { loadProjectConfig } = await import('./config.js');
			const { defaultStatePath, loadState } = await import('./state.js');
			const project = loadProjectConfig(opts.config);
			const state = loadState(defaultStatePath());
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
				printJson({ count: rows.length, jobs: rows });
			} else if (!opts.quiet) {
				if (rows.length === 0) {
					process.stdout.write(
						'No local jobs found. Run `quartu sync` or add a .quartu.json project config.\n'
					);
				} else {
					for (const r of rows) {
						process.stdout.write(
							`${pad(r.id, 44)} ${pad(r.name, 24)} ${r.enabled === false ? 'disabled' : 'enabled '} ${pad(r.cron ?? '-', 16)} ${r.command.slice(0, 60)}\n`
						);
					}
				}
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
		.option('--trigger <trigger>', 'run trigger reported to the server: manual or scheduled (default manual; install passes scheduled)');
	addCommon(runCmd);
	runCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const { ConfigError, loadProjectConfig, tryLoadMachineConfig } = await import('./config.js');
		const { defaultStatePath, loadState } = await import('./state.js');
		const { QuartuClient } = await import('./client.js');
		const local = cmd.opts() as { timeout?: string; trigger?: string };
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
				fail(opts, new ConfigError(`Invalid --trigger value: ${local.trigger} (expected manual or scheduled)`));
			}
			trigger = local.trigger;
		}
		try {
			const project = loadProjectConfig(opts.config);
			const state = loadState(defaultStatePath());
			const { resolveRunJob, executeRun } = await import('./run.js');
			const job = resolveRunJob(id, { projectJobs: project?.config.jobs ?? [], state });
			if (!job) {
				throw new ConfigError(
					`Job not found locally: ${id} (check .quartu.json or run \`quartu sync\` first)`
				);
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
		.description('Create/replace a native \\Quartu\\ Task Scheduler entry that runs `quartu run <id>`')
		.argument('<id>', 'project job id, snapshot nativeId, or name')
		.option('--cron <expr>', 'schedule override (daily/weekly/monthly/minutely cron subset)')
		.option('--name <label>', 'task name segment under \\Quartu\\ (default: job id)')
		.option('--dry-run', 'print the schtasks command without executing it');
	addCommon(installCmd);
	installCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const local = cmd.opts() as { cron?: string; name?: string; dryRun?: boolean };
		const dryRun = local.dryRun === true;
		try {
			const { ConfigError, loadProjectConfig } = await import('./config.js');
			const { defaultStatePath, loadState } = await import('./state.js');
			if (!dryRun && process.platform !== 'win32') {
				throw new ConfigError('install is only supported on Windows (schtasks).');
			}
			const project = loadProjectConfig(opts.config);
			const state = loadState(defaultStatePath());
			const {
				buildCreateArgs,
				buildRunCommand,
				createScheduledTask,
				cronToSchtasks,
				formatSchtasksCommand,
				resolveCliEntry,
				resolveInstallConfigPath,
				resolveInstallJob,
				sanitizeTaskSegment,
				unsupportedCronMessage,
				verifyScheduledTask
			} = await import('./install.js');
			const job = resolveInstallJob(id, { projectJobs: project?.config.jobs ?? [], state });
			if (!job) {
				throw new ConfigError(
					`Job not found locally: ${id} (check .quartu.json or run \`quartu sync\` first)`
				);
			}
			const cronExpr = local.cron ?? job.cronExpr;
			if (!cronExpr) {
				throw new ConfigError(
					`Job ${job.id} has no cron expression — pass --cron "<expr>" (daily/weekly/monthly/minutely).`
				);
			}
			const schedule = cronToSchtasks(cronExpr);
			if (!schedule) throw new ConfigError(unsupportedCronMessage(cronExpr));

			const segmentSource = local.name ?? job.id;
			const segment = sanitizeTaskSegment(segmentSource);
			if (!segment) {
				throw new ConfigError(`Refusing to install: id "${segmentSource}" has no usable task name segment.`);
			}
			if (segment !== segmentSource) {
				warn(opts, `Warning: task name segment "${segmentSource}" sanitized to "${segment}".`);
			}
			const taskName = `\\Quartu\\${segment}`;
			const configPath = resolveInstallConfigPath(opts.config, project?.path);
			const tr = buildRunCommand({
				nodePath: process.execPath,
				cliEntry: resolveCliEntry(),
				configPath,
				id: job.id,
				trigger: 'scheduled'
			});
			const args = buildCreateArgs({ taskName, tr, schedule });
			const command = formatSchtasksCommand(args);

			if (dryRun) {
				if (opts.json) printJson({ dryRun: true, id: job.id, cron: cronExpr, taskName, tr, schedule, command, args });
				else if (!opts.quiet) {
					process.stdout.write(`[dry-run] Would install ${taskName}:\n  ${command}\n`);
				}
				return;
			}

			info(opts, `Installing ${taskName}…`);
			await createScheduledTask(args);
			const verified = await verifyScheduledTask(taskName);
			if (!verified) warn(opts, `Warning: created ${taskName} but could not verify it with schtasks /query.`);

			if (opts.json) {
				printJson({ ok: true, dryRun: false, id: job.id, cron: cronExpr, taskName, tr, schedule, command, args, verified });
			} else if (!opts.quiet) {
				process.stdout.write(`Installed ${taskName} (${cronExpr})${verified ? '' : ' — see warning above'}.\n`);
			}
		} catch (e) {
			fail(opts, e);
		}
	});
	program.addCommand(installCmd);

	// ---------- uninstall ----------
	const uninstallCmd = new Command('uninstall')
		.description('Delete the \\Quartu\\ Task Scheduler entry created by `quartu install` (never native/imported tasks)')
		.argument('<id>', 'job id (or installed task segment) to remove from \\Quartu\\')
		.option('--dry-run', 'print the schtasks command without executing it');
	addCommon(uninstallCmd);
	uninstallCmd.action(async (id: string, _options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const dryRun = (cmd.opts() as { dryRun?: boolean }).dryRun === true;
		try {
			const { ConfigError } = await import('./config.js');
			const {
				buildDeleteArgs,
				deleteScheduledTask,
				formatSchtasksCommand,
				isQuartuTaskName,
				sanitizeTaskSegment
			} = await import('./install.js');
			const segment = sanitizeTaskSegment(id);
			if (!segment) {
				throw new ConfigError(`Refusing to uninstall: id "${id}" has no usable task name segment.`);
			}
			// Sanitization strips path separators, so the result can never escape
			// the \Quartu\ namespace; assert anyway before touching schtasks.
			const taskName = `\\Quartu\\${segment}`;
			if (!isQuartuTaskName(taskName)) {
				throw new ConfigError(`Refusing to uninstall "${taskName}": not a \\Quartu\\ task.`);
			}
			if (segment !== id) warn(opts, `Warning: task name segment "${id}" sanitized to "${segment}".`);
			const args = buildDeleteArgs(taskName);
			const command = formatSchtasksCommand(args);

			if (dryRun) {
				if (opts.json) printJson({ dryRun: true, taskName, command, args });
				else if (!opts.quiet) process.stdout.write(`[dry-run] Would run: ${command}\n`);
				return;
			}
			if (process.platform !== 'win32') {
				throw new ConfigError('uninstall is only supported on Windows (schtasks).');
			}
			info(opts, `Uninstalling ${taskName}…`);
			// A missing task surfaces as SchtasksError -> exit 1 (documented):
			// the requested end state was not reached, but this is not a usage error.
			await deleteScheduledTask(taskName);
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
			'Remove stale entries (no longer in Task Scheduler) from the local sync snapshot only'
		)
		.option('--dry-run', 'show stale entries without modifying state');
	addCommon(pruneCmd);
	pruneCmd.action(async (_options: unknown, cmd: Command) => {
		const opts = mergedOpts(cmd);
		const dryRun = (cmd.opts() as { dryRun?: boolean }).dryRun === true;
		try {
			const { defaultStatePath, loadState, saveState } = await import('./state.js');
			const statePath = defaultStatePath();
			const state = loadState(statePath);
			if (!state || Object.keys(state.jobs).length === 0) {
				if (opts.json) printJson({ pruned: [], dryRun });
				else if (!opts.quiet) process.stdout.write('No local sync snapshot to prune.\n');
				return;
			}
			const { scanWindowsTasks } = await import('./scan-windows.js');
			const scanned = await scanWindowsTasks();
			const present = new Set(scanned.map((j) => j.nativeId));
			const stale = Object.keys(state.jobs)
				.filter((id) => !present.has(id))
				.sort();

			if (!dryRun && stale.length > 0) {
				for (const id of stale) {
					delete state.jobs[id];
					delete state.jobIds[id];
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

	await program.parseAsync(process.argv);
}

main().catch((e: unknown) => {
	process.stderr.write(`${pc.red(`Error: ${errorMessage(e)}`)}\n`);
	process.exit(exitCodeForError(e));
});
