import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { expandEnvInRecord, expandEnvVars } from './paths.js';
import type { ProjectJob } from './config.js';

const execFileAsync = promisify(execFile);

export type RunTrigger = 'manual' | 'scheduled';

/** Per-stream in-memory capture cap (~256KB); see BoundedCapture. */
export const MAX_CAPTURE_CHARS = 256 * 1024;

/**
 * Bounded head+tail retention for a child stream. Keeps the first ~60% and a
 * sliding last window, discarding the middle once the cap is exceeded, so a
 * chatty/never-ending job cannot grow memory without bound. The pipe keeps
 * draining (chunks past the cap only update the tail window) so the child
 * never blocks on a full pipe; the final 8000-char head/tail truncation in
 * the run report still sees the true head and true tail.
 */
export class BoundedCapture {
	readonly capacity: number;
	private head = '';
	private tail = '';
	private readonly headLimit: number;
	private readonly tailLimit: number;
	private seen = 0;

	constructor(capacity: number = MAX_CAPTURE_CHARS) {
		this.capacity = capacity;
		this.headLimit = Math.floor(capacity * 0.6);
		this.tailLimit = capacity - this.headLimit;
	}

	append(chunk: string): void {
		if (!chunk) return;
		this.seen += chunk.length;
		let rest = chunk;
		if (this.head.length < this.headLimit) {
			const room = this.headLimit - this.head.length;
			this.head += rest.slice(0, room);
			rest = rest.slice(room);
			if (!rest) return;
		}
		if (rest.length >= this.tailLimit) {
			this.tail = rest.slice(rest.length - this.tailLimit);
		} else {
			this.tail += rest;
			if (this.tail.length > this.tailLimit) {
				this.tail = this.tail.slice(this.tail.length - this.tailLimit);
			}
		}
	}

	/** Retained text (head+tail, length <= capacity). */
	toString(): string {
		return this.head + this.tail;
	}

	get length(): number {
		return this.head.length + this.tail.length;
	}

	get totalSeen(): number {
		return this.seen;
	}

	get truncated(): boolean {
		return this.seen > this.capacity;
	}
}

/**
 * Kill a child and (on Windows) its whole process tree. With shell:true the
 * direct child is a shell, so plain kill() would orphan grandchildren;
 * taskkill /T /F reaps the tree. Falls back to child.kill() on any failure.
 */
export async function killProcessTree(
	child: ChildProcess,
	platform: string = process.platform
): Promise<void> {
	const pid = child.pid;
	if (platform === 'win32' && pid !== undefined) {
		try {
			await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 10_000 });
			return;
		} catch {
			// fall through to plain kill
		}
	}
	try {
		child.kill();
	} catch {
		// already gone
	}
}
import type { StateJobSnapshot, SyncState } from './state.js';

export interface ResolvedRunJob {
	id: string;
	name: string;
	command: string;
	cwd?: string;
	env?: Record<string, string>;
}

export function truncateOutput(text: string, max = 8000): string {
	if (text.length <= max) return text;
	const marker = '\n...[truncated]...\n';
	const keep = max - marker.length;
	const head = Math.floor(keep * 0.6);
	const tail = keep - head;
	return text.slice(0, head) + marker + text.slice(text.length - tail);
}

export function resolveRunJob(
	id: string,
	opts: { projectJobs?: ProjectJob[]; state?: SyncState | null }
): ResolvedRunJob | null {
	const projectJobs = opts.projectJobs ?? [];
	const byProject = projectJobs.find((j) => j.id === id || j.name === id);
	const state = opts.state;
	const stateJobs: StateJobSnapshot[] = state ? Object.values(state.jobs) : [];
	// The registry identity for an installed job is its \Quartu\<id> wrapper
	// task (from sync), while execution comes from the project definition.
	const stateForProject = byProject
		? stateJobs.find(
				(j) => j.nativeId === byProject.id || j.name === byProject.id || j.name === byProject.name
			)
		: undefined;
	if (byProject) {
		return {
			id: stateForProject?.nativeId ?? byProject.id,
			name: byProject.name,
			command: byProject.cmd,
			cwd: byProject.cwd,
			env: byProject.env
		};
	}
	if (state) {
		const jobs = stateJobs;
		const byNative = jobs.find((j) => j.nativeId === id || j.name === id);
		if (byNative)
			return { id: byNative.nativeId, name: byNative.name, command: byNative.command ?? '' };
		// Match by server job id if known locally.
		const nativeForServerId = Object.entries(state.jobIds).find(([, v]) => v === id)?.[0];
		if (nativeForServerId) {
			const j = state.jobs[nativeForServerId];
			if (j) return { id: j.nativeId, name: j.name, command: j.command ?? '' };
		}
	}
	return null;
}

export interface ExecutedRun {
	exitCode: number;
	signal: string | null;
	timedOut: boolean;
	stdout: string;
	stderr: string;
	startedAt: string;
	finishedAt: string;
}

export async function executeRun(
	job: ResolvedRunJob,
	opts: { timeoutMs?: number } = {}
): Promise<ExecutedRun> {
	const timeoutMs = opts.timeoutMs ?? 600_000;
	const startedAt = new Date().toISOString();
	const cwd = job.cwd ? expandEnvVars(job.cwd) : undefined;
	const extraEnv = job.env ? expandEnvInRecord(job.env) : {};
	const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv };

	return new Promise<ExecutedRun>((resolvePromise) => {
		const stdout = new BoundedCapture();
		const stderr = new BoundedCapture();
		let timedOut = false;
		let settled = false;

		const child = spawn(job.command, {
			shell: process.platform === 'win32',
			cwd,
			env
		});

		const timer = setTimeout(() => {
			timedOut = true;
			// Kill the whole tree (shell:true orphans grandchildren on Windows).
			void killProcessTree(child).catch(() => undefined);
		}, timeoutMs);

		const finish = (exitCode: number, signal: string | null): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolvePromise({
				exitCode,
				signal,
				timedOut,
				stdout: truncateOutput(stdout.toString()),
				stderr: truncateOutput(stderr.toString()),
				startedAt,
				finishedAt: new Date().toISOString()
			});
		};

		child.stdout?.on('data', (chunk: Buffer) => {
			stdout.append(chunk.toString('utf8'));
		});
		child.stderr?.on('data', (chunk: Buffer) => {
			stderr.append(chunk.toString('utf8'));
		});
		child.on('error', (err) => {
			stderr.append(`${err.message}\n`);
			finish(1, null);
		});
		child.on('close', (code, signal) => {
			finish(code ?? 1, signal ? String(signal) : null);
		});
	});
}
