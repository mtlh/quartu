import { spawn } from 'node:child_process';
import { expandEnvInRecord, expandEnvVars, type ProjectJob } from './config.js';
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
	if (byProject) {
		return {
			id: byProject.id,
			name: byProject.name,
			command: byProject.cmd,
			cwd: byProject.cwd,
			env: byProject.env
		};
	}
	const state = opts.state;
	if (state) {
		const jobs: StateJobSnapshot[] = Object.values(state.jobs);
		const byNative = jobs.find((j) => j.nativeId === id || j.name === id);
		if (byNative) return { id: byNative.nativeId, name: byNative.name, command: byNative.command };
		// Match by server job id if known locally.
		const nativeForServerId = Object.entries(state.jobIds).find(([, v]) => v === id)?.[0];
		if (nativeForServerId) {
			const j = state.jobs[nativeForServerId];
			if (j) return { id: j.nativeId, name: j.name, command: j.command };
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
		let stdout = '';
		let stderr = '';
		let timedOut = false;
		let settled = false;

		const child = spawn(job.command, {
			shell: process.platform === 'win32',
			cwd,
			env
		});

		const timer = setTimeout(() => {
			timedOut = true;
			child.kill();
		}, timeoutMs);

		const finish = (exitCode: number, signal: string | null): void => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolvePromise({
				exitCode,
				signal,
				timedOut,
				stdout: truncateOutput(stdout),
				stderr: truncateOutput(stderr),
				startedAt,
				finishedAt: new Date().toISOString()
			});
		};

		child.stdout?.on('data', (chunk: Buffer) => {
			stdout += chunk.toString('utf8');
		});
		child.stderr?.on('data', (chunk: Buffer) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', (err) => {
			stderr += `${err.message}\n`;
			finish(1, null);
		});
		child.on('close', (code, signal) => {
			finish(code ?? 1, signal ? String(signal) : null);
		});
	});
}
