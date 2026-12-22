import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { defaultUserConfigDir, defaultUserConfigPath, type ProjectJob } from './config.js';
import { normalizeCronExpr } from './cron.js';
import type { SyncState } from './state.js';

const execFileAsync = promisify(execFile);

/** schtasks operation failed (incl. uninstall "not found") — CLI exit 1, see cli.ts. */
export class SchtasksError extends Error {
	readonly code = 1 as const;
	constructor(message: string) {
		super(message);
		this.name = 'SchtasksError';
	}
}

export interface SchtasksSchedule {
	sc: string;
	mo?: number;
	d?: string;
	st?: string;
}

const DOW_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;

function parseSmallInt(field: string): number | null {
	if (!/^\d+$/.test(field)) return null;
	const n = Number(field);
	return Number.isInteger(n) ? n : null;
}

/**
 * Convert a cron expression to schtasks /create schedule args.
 * The expression is first normalised (aliases expanded, JAN–DEC/SUN–SAT
 * names → numbers, `?` → `*`), so named/alias forms install or refuse
 * exactly as their numeric equivalents do. Supported subset only:
 *   every-minute  /  step-minute form  -> MINUTE (mo 1 / N)
 *   M H * * *                          -> DAILY /st HH:MM
 *   M H * * DOW (numeric 0-7, comma)   -> WEEKLY /d MON,... /st HH:MM
 *   M H D * * (numeric dom, comma)     -> MONTHLY /d D,... /st HH:MM
 * Anything else (ranges, steps outside minutely, month != *, dom+dow both
 * restricted, L/W/# specials, ...) returns null.
 */
export function cronToSchtasks(expr: string): SchtasksSchedule | null {
	const normalized = normalizeCronExpr(expr);
	if (normalized === null) return null;
	const fields = normalized
		.trim()
		.split(/\s+/)
		.filter((f) => f.length > 0);
	if (fields.length !== 5) return null;
	const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string];
	if (month !== '*') return null;

	// Minutely: every minute, or every N minutes, in every hour.
	// `/st 00:00` anchors schtasks' repetition to the clock boundary; without
	// it Windows starts counting from task-creation time (e.g. :55 past), so a
	// `*/30` cron would fire at :25/:55 instead of :00/:30. Only steps that
	// divide an hour have an exact clock-aligned equivalent in Vixie cron.
	if (hour === '*' && dom === '*' && dow === '*') {
		if (minute === '*') return { sc: 'MINUTE', mo: 1, st: '00:00' };
		const step = minute.match(/^\*\/(\d+)$/);
		if (step) {
			const n = Number(step[1]);
			if (n >= 1 && n <= 59 && 60 % n === 0) {
				return { sc: 'MINUTE', mo: n, st: '00:00' };
			}
		}
		return null;
	}

	const m = parseSmallInt(minute);
	const h = parseSmallInt(hour);
	if (m === null || h === null || m > 59 || h > 23) return null;
	const st = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

	const domRestricted = dom !== '*';
	const dowRestricted = dow !== '*';
	if (domRestricted && dowRestricted) return null;
	if (!domRestricted && !dowRestricted) return { sc: 'DAILY', st };

	if (dowRestricted) {
		const names: string[] = [];
		for (const part of dow.split(',')) {
			const n = parseSmallInt(part.trim());
			if (n === null || n > 7) return null;
			const name = DOW_NAMES[n % 7] as string;
			if (!names.includes(name)) names.push(name);
		}
		if (names.length === 0) return null;
		return { sc: 'WEEKLY', d: names.join(','), st };
	}

	const days: number[] = [];
	for (const part of dom.split(',')) {
		const n = parseSmallInt(part.trim());
		if (n === null || n < 1 || n > 31) return null;
		if (!days.includes(n)) days.push(n);
	}
	if (days.length === 0) return null;
	return { sc: 'MONTHLY', d: days.join(','), st };
}

export function unsupportedCronMessage(expr: string): string {
	return `unsupported cron for schtasks install: ${expr} — install a daily/weekly/monthly/minutely schedule or create the native task manually then \`quartu sync\``;
}

/** Strip characters illegal in a Task Scheduler task name segment. */
export function sanitizeTaskSegment(id: string): string {
	return (
		id
			.replace(/[/\\:*?"<>|]/g, '-')
			// eslint-disable-next-line no-control-regex -- sanitising task names strips control characters
			.replace(/[\u0000-\u001f]/g, '-')
			.replace(/-+/g, '-')
			.replace(/^[\s.-]+/, '')
			.replace(/[\s.-]+$/, '')
	);
}

export function schtasksTaskName(id: string): string {
	const segment = sanitizeTaskSegment(id) || 'quartu-job';
	return `\\Quartu\\${segment}`;
}

/** True only for tasks inside the Quartu-owned namespace (never \Microsoft\... etc.). */
export function isQuartuTaskName(taskName: string): boolean {
	if (!taskName.startsWith('\\Quartu\\')) return false;
	const rest = taskName.slice('\\Quartu\\'.length);
	return rest.length > 0 && !rest.includes('\\') && !rest.includes('/');
}

/** Wrap one token in double quotes for a Windows command line. */
export function quoteWindowsArg(value: string): string {
	// A literal " cannot appear in a Windows path/id anyway; encode it so it
	// cannot break out of the quoted token.
	return `"${value.replace(/"/g, '%22')}"`;
}

export interface BuildRunCommandInput {
	nodePath: string;
	cliEntry: string;
	configPath: string;
	id: string;
	/** Defaults to 'scheduled': installed tasks are invoked by Task Scheduler. */
	trigger?: 'manual' | 'scheduled';
}

/** The /tr value: "<node>" "<cli>" -c "<config>" run "<id>" --trigger scheduled. */
export function buildRunCommand(input: BuildRunCommandInput): string {
	return [
		quoteWindowsArg(input.nodePath),
		quoteWindowsArg(input.cliEntry),
		'-c',
		quoteWindowsArg(input.configPath),
		'run',
		quoteWindowsArg(input.id),
		'--trigger',
		input.trigger ?? 'scheduled'
	].join(' ');
}

/** Directory holding the per-job hidden launcher scripts written by `install`. */
export function hiddenRunnerDir(configDir: string = defaultUserConfigDir()): string {
	return join(configDir, 'tasks');
}

/** Path of the VBS launcher for one native task segment. */
export function hiddenRunnerScriptPath(
	segment: string,
	configDir: string = defaultUserConfigDir()
): string {
	const safe = sanitizeTaskSegment(segment) || 'quartu-job';
	return join(hiddenRunnerDir(configDir), `${safe}.vbs`);
}

/**
 * Task Scheduler `/tr` value for a hidden run: wscript.exe is a GUI-subsystem
 * binary, so running the VBS launcher never creates a console window on the
 * desktop (unlike launching node.exe directly under an interactive task).
 */
export function buildHiddenTaskCommand(scriptPath: string): string {
	return `wscript.exe //B //Nologo ${quoteWindowsArg(scriptPath)}`;
}

function vbsStringLiteral(value: string): string {
	return `"${value.replace(/"/g, '""')}"`;
}

/**
 * Content of the generated VBS launcher: WshShell.Run with window style 0
 * (hidden), waiting for completion and propagating the exit code so Task
 * Scheduler's Last Result still reflects the job outcome.
 */
export function renderHiddenRunnerScript(command: string): string {
	return [
		"' Generated by Quartu: runs the scheduled job without opening a console window.",
		'On Error Resume Next',
		'Dim shell, code',
		'Set shell = CreateObject("WScript.Shell")',
		'If Err.Number <> 0 Then WScript.Quit 1',
		`code = shell.Run(${vbsStringLiteral(command)}, 0, True)`,
		'If Err.Number <> 0 Then WScript.Quit 1',
		'WScript.Quit code',
		''
	].join('\r\n');
}

/** Write the launcher as UTF-16LE with BOM so WSH reads non-ASCII paths correctly. */
export function writeHiddenRunnerScript(scriptPath: string, command: string): void {
	mkdirSync(dirname(scriptPath), { recursive: true });
	const body = Buffer.from(renderHiddenRunnerScript(command), 'utf16le');
	writeFileSync(scriptPath, Buffer.concat([Buffer.from([0xff, 0xfe]), body]));
}

export interface BuildCreateArgsInput {
	taskName: string;
	tr: string;
	schedule: SchtasksSchedule;
}

export function buildCreateArgs(input: BuildCreateArgsInput): string[] {
	const args = ['/create', '/tn', input.taskName, '/tr', input.tr, '/sc', input.schedule.sc];
	if (input.schedule.mo !== undefined) args.push('/mo', String(input.schedule.mo));
	if (input.schedule.d !== undefined) args.push('/d', input.schedule.d);
	if (input.schedule.st !== undefined) args.push('/st', input.schedule.st);
	args.push('/f');
	return args;
}

export function buildDeleteArgs(taskName: string): string[] {
	return ['/delete', '/tn', taskName, '/f'];
}

/** Display-only rendering of a schtasks argv (not used for execution). */
export function formatSchtasksCommand(args: string[]): string {
	const rendered = args.map((a) => {
		if (a.includes('"')) return a; // /tr value already carries its own quoting
		return /[\s]/.test(a) ? `"${a}"` : a;
	});
	return `schtasks ${rendered.join(' ')}`;
}

/**
 * Locate the built cli.js entry. Prefer a .js argv[1] (dist/cli.js under node
 * and under the npm bin shim); fall back to cli.js next to this module, then
 * ../dist/cli.js (tsx dev from src/), then argv[1] as-is.
 */
export function resolveCliEntry(
	argv1: string | undefined = process.argv[1],
	moduleDir: string = dirname(fileURLToPath(import.meta.url)),
	exists: (p: string) => boolean = existsSync
): string {
	const candidates: string[] = [];
	if (argv1 && argv1.endsWith('.js')) candidates.push(resolve(argv1));
	candidates.push(join(moduleDir, 'cli.js'), join(moduleDir, '..', 'dist', 'cli.js'));
	if (argv1) candidates.push(resolve(argv1));
	for (const c of candidates) {
		if (exists(c)) return c;
	}
	return argv1 ? resolve(argv1) : join(moduleDir, 'cli.js');
}

/** Config path baked into the scheduled `quartu run` invocation. */
export function resolveInstallConfigPath(
	explicitConfig: string | undefined,
	projectPath: string | null | undefined
): string {
	if (explicitConfig) return resolve(explicitConfig);
	if (projectPath) return resolve(projectPath);
	return defaultUserConfigPath();
}

export interface InstallJob {
	id: string;
	name: string;
	cronExpr: string | null;
}

/** Resolve a job for install: project config first, else last-sync snapshot. */
export function resolveInstallJob(
	id: string,
	opts: { projectJobs?: ProjectJob[]; state?: SyncState | null }
): InstallJob | null {
	const byProject = (opts.projectJobs ?? []).find((j) => j.id === id || j.name === id);
	if (byProject) return { id: byProject.id, name: byProject.name, cronExpr: byProject.cron };
	const state = opts.state;
	if (state) {
		const jobs = Object.values(state.jobs);
		const byNative = jobs.find((j) => j.nativeId === id || j.name === id);
		if (byNative)
			return { id: byNative.nativeId, name: byNative.name, cronExpr: byNative.cronExpr };
		const nativeForServerId = Object.entries(state.jobIds).find(([, v]) => v === id)?.[0];
		if (nativeForServerId) {
			const j = Object.hasOwn(state.jobs, nativeForServerId)
				? state.jobs[nativeForServerId]
				: undefined;
			if (j) return { id: j.nativeId, name: j.name, cronExpr: j.cronExpr };
		}
	}
	return null;
}

async function execSchtasks(args: string[]): Promise<{ stdout: string; stderr: string }> {
	try {
		const { stdout, stderr } = await execFileAsync('schtasks', args, {
			encoding: 'utf8',
			timeout: 60_000,
			maxBuffer: 4 * 1024 * 1024,
			windowsHide: true
		});
		return { stdout, stderr };
	} catch (e) {
		const err = e as { stdout?: string; stderr?: string; message?: string };
		const detail = [err.stderr, err.stdout]
			.map((s) => (s ?? '').trim())
			.filter((s) => s.length > 0)
			.join(' ')
			.slice(0, 500);
		throw new SchtasksError(
			`schtasks ${args.join(' ')} failed${detail ? `: ${detail}` : `: ${err.message ?? String(e)}`}`
		);
	}
}

export async function createScheduledTask(args: string[]): Promise<void> {
	await execSchtasks(args);
}

export async function deleteScheduledTask(taskName: string): Promise<void> {
	await execSchtasks(buildDeleteArgs(taskName));
}

/** Best-effort existence check; false on any failure. */
export async function verifyScheduledTask(taskName: string): Promise<boolean> {
	try {
		await execFileAsync('schtasks', ['/query', '/tn', taskName], {
			encoding: 'utf8',
			timeout: 30_000,
			maxBuffer: 4 * 1024 * 1024,
			windowsHide: true
		});
		return true;
	} catch {
		return false;
	}
}
