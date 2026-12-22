import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commandFingerprint, type SyncJobInput } from './client.js';
import { defaultUserConfigDir } from './paths.js';

export interface StateJobSnapshot extends Omit<SyncJobInput, 'commandFingerprint'> {
	/**
	 * Local-only plaintext command, kept in state.json so `quartu run` can
	 * execute jobs without re-scanning. NEVER sent to the server (the wire
	 * shape is SyncJobInput, which has no command field). Optional because
	 * state files written by older versions may lack the fingerprint (they
	 * carry only `command`) — diffJobs hashes those on the fly.
	 */
	command?: string;
	commandFingerprint?: string | null;
	scheduleType?: string;
}

export interface SyncState {
	version: 1;
	machineId: string | null;
	syncedAt: string | null;
	serverUrl: string | null;
	jobs: Record<string, StateJobSnapshot>;
	jobIds: Record<string, string>;
}

export function emptyState(): SyncState {
	return { version: 1, machineId: null, syncedAt: null, serverUrl: null, jobs: {}, jobIds: {} };
}

export function defaultStatePath(configDir?: string): string {
	return join(configDir ?? defaultUserConfigDir(), 'state.json');
}

export class StateError extends Error {
	readonly code = 2 as const;
	constructor(message: string) {
		super(message);
		this.name = 'StateError';
	}
}

export function loadState(path: string = defaultStatePath()): SyncState | null {
	if (!existsSync(path)) return null;
	let text: string;
	try {
		text = readFileSync(path, 'utf8');
	} catch {
		throw new StateError(`Cannot read state file: ${path}`);
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text) as unknown;
	} catch (e) {
		throw new StateError(
			`Invalid JSON in state file ${path}: ${e instanceof Error ? e.message : String(e)}`
		);
	}
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new StateError(`Invalid state file: ${path}`);
	}
	const obj = raw as Record<string, unknown>;
	const base = emptyState();
	return {
		version: 1,
		machineId: typeof obj.machineId === 'string' ? obj.machineId : null,
		syncedAt: typeof obj.syncedAt === 'string' ? obj.syncedAt : null,
		serverUrl: typeof obj.serverUrl === 'string' ? obj.serverUrl : null,
		jobs:
			obj.jobs !== null && typeof obj.jobs === 'object' && !Array.isArray(obj.jobs)
				? (obj.jobs as Record<string, StateJobSnapshot>)
				: base.jobs,
		jobIds:
			obj.jobIds !== null && typeof obj.jobIds === 'object' && !Array.isArray(obj.jobIds)
				? (obj.jobIds as Record<string, string>)
				: base.jobIds
	};
}

export function tryLoadState(path: string = defaultStatePath()): SyncState | null {
	try {
		return loadState(path);
	} catch {
		return null;
	}
}

export function saveState(state: SyncState, path: string = defaultStatePath()): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

export function snapshotState(
	jobs: StateJobSnapshot[],
	opts: {
		machineId?: string | null;
		jobIds?: Record<string, string>;
		serverUrl?: string | null;
		syncedAt?: string;
	}
): SyncState {
	const map: Record<string, StateJobSnapshot> = {};
	for (const j of jobs) map[j.nativeId] = j;
	return {
		version: 1,
		machineId: opts.machineId ?? null,
		syncedAt: opts.syncedAt ?? new Date().toISOString(),
		serverUrl: opts.serverUrl ?? null,
		jobs: map,
		jobIds: opts.jobIds ?? {}
	};
}

export interface StateDiff {
	added: string[];
	changed: string[];
	removed: string[];
	unchanged: number;
}

function comparable(j: StateJobSnapshot): string {
	// Compare fingerprints, not plaintext: identical for legacy state files
	// that only carry `command`, without diffing on the secret itself.
	const fingerprint = j.commandFingerprint ?? (j.command ? commandFingerprint(j.command) : null);
	return JSON.stringify([
		j.name,
		j.cronExpr,
		j.timezone,
		fingerprint,
		j.enabled,
		j.source,
		j.target,
		j.jitterSeconds ?? 0
	]);
}

export function diffJobs(prev: SyncState | null, nextJobs: StateJobSnapshot[]): StateDiff {
	const prevJobs = prev?.jobs ?? {};
	const nextMap: Record<string, StateJobSnapshot> = {};
	for (const j of nextJobs) nextMap[j.nativeId] = j;

	const added: string[] = [];
	const changed: string[] = [];
	const removed: string[] = [];
	let unchanged = 0;

	for (const [id, job] of Object.entries(nextMap)) {
		const old = Object.hasOwn(prevJobs, id) ? prevJobs[id] : undefined;
		if (!old) added.push(id);
		else if (comparable(old) !== comparable(job)) changed.push(id);
		else unchanged += 1;
	}
	for (const id of Object.keys(prevJobs)) {
		if (!(id in nextMap)) removed.push(id);
	}
	added.sort();
	changed.sort();
	removed.sort();
	return { added, changed, removed, unchanged };
}
