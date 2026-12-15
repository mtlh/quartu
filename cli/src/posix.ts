import { spawn } from 'node:child_process';
import {
	parseQuartuCrontab,
	removeManagedCrontabEntry,
	segmentFromQuartuRef,
	upsertManagedCrontabEntry,
	quartuNativeId
} from './crontab.js';
import type { ScannedJob } from './scan-windows.js';

/**
 * POSIX (Linux/macOS) crontab IO backend.
 *
 * The platform, the `crontab` executable invocation, and (via
 * {@link ./crontab.js}) all parsing/rendering are behind seams: callers and
 * tests inject a {@link CommandRunner} and a platform string, so the full
 * read/install/uninstall/verify round-trip can be simulated on a Windows
 * dev host. Production defaults shell out to the user's own `crontab`.
 */

/** crontab operation failed — CLI exit 1, see main.ts exitCodeForError. */
export class CrontabError extends Error {
	readonly code = 1 as const;
	readonly stdout?: string;
	readonly stderr?: string;
	constructor(message: string, opts: { stdout?: string; stderr?: string } = {}) {
		super(message);
		this.name = 'CrontabError';
		this.stdout = opts.stdout;
		this.stderr = opts.stderr;
	}
}

export interface CommandRunnerInput {
	file: string;
	args: string[];
	input?: string;
	timeoutMs?: number;
}

export interface CommandRunnerResult {
	stdout: string;
	stderr: string;
}

export type CommandRunner = (input: CommandRunnerInput) => Promise<CommandRunnerResult>;

export const POSIX_PLATFORMS = ['linux', 'darwin'] as const;
export type PosixPlatform = (typeof POSIX_PLATFORMS)[number];

export function isPosixPlatform(platform: string): platform is PosixPlatform {
	return platform === 'linux' || platform === 'darwin';
}

function assertPosixPlatform(platform: string): PosixPlatform {
	if (!isPosixPlatform(platform)) {
		throw new CrontabError(
			`User crontab is only available on Linux/macOS (got platform "${platform}").`
		);
	}
	return platform;
}

/** Default runner: spawn the command, feed stdin, collect stdout/stderr. */
export const defaultCommandRunner: CommandRunner = (input) =>
	new Promise<CommandRunnerResult>((resolvePromise, rejectPromise) => {
		const timeoutMs = input.timeoutMs ?? 30_000;
		let stdout = '';
		let stderr = '';
		let settled = false;
		const child = spawn(input.file, input.args, { stdio: ['pipe', 'pipe', 'pipe'] });
		const timer = setTimeout(() => {
			try {
				child.kill();
			} catch {
				// already gone
			}
		}, timeoutMs);
		child.stdout?.on('data', (chunk: Buffer) => {
			stdout += chunk.toString('utf8');
		});
		child.stderr?.on('data', (chunk: Buffer) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', (err) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			rejectPromise(
				new CrontabError(`${input.file} ${input.args.join(' ')} failed: ${err.message}`, {
					stdout,
					stderr
				})
			);
		});
		child.on('close', (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (code === 0) {
				resolvePromise({ stdout, stderr });
			} else {
				const detail = stderr.trim().slice(0, 500);
				rejectPromise(
					new CrontabError(
						`${input.file} ${input.args.join(' ')} failed (exit ${code ?? 'null'})${detail ? `: ${detail}` : ''}`,
						{ stdout, stderr }
					)
				);
			}
		});
		if (input.input !== undefined) child.stdin?.write(input.input);
		child.stdin?.end();
	});

export interface PosixBackendOpts {
	platform?: string;
	runner?: CommandRunner;
	crontabCommand?: string;
}

function resolveOpts(opts: PosixBackendOpts): Required<Pick<PosixBackendOpts, 'platform' | 'crontabCommand'>> & {
	runner: CommandRunner;
} {
	return {
		platform: assertPosixPlatform(opts.platform ?? process.platform),
		runner: opts.runner ?? defaultCommandRunner,
		crontabCommand: opts.crontabCommand ?? 'crontab'
	};
}

const NO_CRONTAB_RE = /no crontab/i;

function errorText(e: unknown): string {
	if (e instanceof CrontabError) return `${e.stderr ?? ''}\n${e.message}`;
	return e instanceof Error ? e.message : String(e);
}

/**
 * Read the user's crontab. "No crontab for <user>" (exit 1 on Linux and
 * macOS when none is installed yet) is an empty crontab, not a failure.
 */
export async function readUserCrontab(opts: PosixBackendOpts = {}): Promise<string> {
	const { runner, crontabCommand, platform } = resolveOpts(opts);
	void platform;
	try {
		const { stdout } = await runner({ file: crontabCommand, args: ['-l'] });
		return stdout;
	} catch (e) {
		if (NO_CRONTAB_RE.test(errorText(e))) return '';
		throw e;
	}
}

export async function writeUserCrontab(text: string, opts: PosixBackendOpts = {}): Promise<void> {
	const { runner, crontabCommand } = resolveOpts(opts);
	const body = text.length === 0 || text.endsWith('\n') ? text : `${text}\n`;
	await runner({ file: crontabCommand, args: ['-'], input: body });
}

/** Doctor probe: crontab reachable (an absent user crontab still counts). */
export async function probeUserCrontab(opts: PosixBackendOpts = {}): Promise<boolean> {
	await readUserCrontab(opts);
	return true;
}

export async function scanPosixTasks(
	opts: PosixBackendOpts & { timezone?: string } = {}
): Promise<ScannedJob[]> {
	const text = await readUserCrontab(opts);
	return parseQuartuCrontab(text, opts.timezone ? { timezone: opts.timezone } : {});
}

export interface InstallPosixResult {
	segment: string;
	nativeId: string;
	line: string;
	verified: boolean;
}

/**
 * Create/replace only the target job's managed crontab entry, then verify
 * by re-reading. Foreign lines are preserved verbatim (see crontab.ts).
 */
export async function installPosixEntry(
	input: { segment: string; cronExpr: string; command: string },
	opts: PosixBackendOpts = {}
): Promise<InstallPosixResult> {
	const segment = segmentFromQuartuRef(input.segment);
	if (!segment) throw new CrontabError(`Refusing to install: id "${input.segment}" has no usable segment.`);
	const current = await readUserCrontab(opts);
	const next = upsertManagedCrontabEntry(current, {
		segment,
		cronExpr: input.cronExpr,
		command: input.command
	});
	await writeUserCrontab(next, opts);
	const line = next
		.split('\n')
		.find((l) => l.endsWith(`# quartu:${segment}`)) as string;
	const verified = parseQuartuCrontab(await readUserCrontab(opts)).some(
		(j) => j.nativeId === quartuNativeId(segment)
	);
	return { segment, nativeId: quartuNativeId(segment), line, verified };
}

export interface UninstallPosixResult {
	segment: string;
	nativeId: string;
	removed: number;
}

/**
 * Remove ONLY Quartu-managed entries for the target segment. Throws
 * {@link CrontabError} (exit 1) when no such entry exists, mirroring
 * schtasks uninstall of a missing task; foreign lines are never touched.
 */
export async function uninstallPosixEntry(
	input: { id: string },
	opts: PosixBackendOpts = {}
): Promise<UninstallPosixResult> {
	const segment = segmentFromQuartuRef(input.id);
	if (!segment) throw new CrontabError(`Refusing to uninstall: id "${input.id}" has no usable segment.`);
	const current = await readUserCrontab(opts);
	const { text, removed } = removeManagedCrontabEntry(current, segment);
	if (removed === 0) {
		throw new CrontabError(
			`No Quartu-managed crontab entry for "${input.id}" (quartu:${segment}) — nothing removed.`
		);
	}
	await writeUserCrontab(text, opts);
	return { segment, nativeId: quartuNativeId(segment), removed };
}
