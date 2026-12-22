import type { CreateHttpJobInput, CreateHttpJobResponse } from './client.js';
import { ConfigError } from './paths.js';

/**
 * Registry export/import transfer logic (pure seams; main.ts wires files +
 * the real client). The export document mirrors the server's
 * buildRegistryExport (src/lib/server/db.ts): versioned JSON with header
 * VALUES redacted to names, local commands fingerprint-only, no token hashes.
 * Import can only recreate HTTP jobs server-side — local rows belong to a
 * machine's native scheduler and cloud rows to a Cloudflare import — so both
 * are reported as skipped, honestly, never silently dropped.
 */

/** One job as it appears in an export file (all fields optional-tolerant on parse). */
export interface ExportJob {
	id?: string;
	name: string;
	target: string;
	machineId?: string | null;
	machineName?: string | null;
	source?: string;
	nativeId?: string | null;
	cronExpr?: string | null;
	timezone?: string;
	enabled?: boolean;
	tags?: string[];
	lastRunAt?: string | null;
	nextRunAt?: string | null;
	lastStatus?: string | null;
	lastStatusCode?: number | null;
	commandFingerprint?: string | null;
	url?: string | null;
	timeoutMs?: number;
	timeoutSeconds?: number;
	expectBodyPrefix?: string | null;
	/** HTTP method (not a secret). The request BODY is never exported — see bodySet. */
	method?: string;
	expectedStatus?: number | null;
	/** Random delay applied to scheduled fires, whole seconds (0 = none). */
	jitterSeconds?: number;
	/** Whether the job carries a (secret, never-exported) request body. */
	bodySet?: boolean;
	/** Header names only. A stray `headers` object on parse is reduced to names. */
	headerNames?: string[];
	headers?: Record<string, string>;
}

export interface ExportMachine {
	id: string;
	name: string;
	os?: string;
	cliVersion?: string;
	lastSeenAt?: string | null;
	createdAt?: string;
}

export interface RegistryExportFile {
	version: number;
	exportedAt: string;
	jobs: ExportJob[];
	machines: ExportMachine[];
}

export const SUPPORTED_EXPORT_VERSIONS = [1] as const;

function isRecord(v: unknown): v is Record<string, unknown> {
	return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function toExportJob(raw: unknown, index: number): ExportJob {
	if (!isRecord(raw)) throw new ConfigError(`Export job #${index + 1} is not an object.`);
	const name = typeof raw['name'] === 'string' ? raw['name'] : '';
	const target = typeof raw['target'] === 'string' ? raw['target'] : 'local';
	if (!name) throw new ConfigError(`Export job #${index + 1} has no name.`);
	// Defensive redaction: even a hand-made/hand-edited export must not leak
	// header values — keep names, drop values entirely.
	const headerNames = new Set<string>();
	if (Array.isArray(raw['headerNames'])) {
		for (const h of raw['headerNames'] as unknown[]) {
			if (typeof h === 'string' && h) headerNames.add(h);
		}
	}
	if (isRecord(raw['headers'])) {
		for (const k of Object.keys(raw['headers'])) headerNames.add(k);
	}
	const job: ExportJob = {
		name,
		target,
		...(typeof raw['id'] === 'string' ? { id: raw['id'] } : {}),
		...(typeof raw['machineName'] === 'string' ? { machineName: raw['machineName'] } : {}),
		...(typeof raw['source'] === 'string' ? { source: raw['source'] } : {}),
		...(typeof raw['timezone'] === 'string' ? { timezone: raw['timezone'] } : {}),
		enabled: raw['enabled'] !== false,
		tags: Array.isArray(raw['tags'])
			? (raw['tags'] as unknown[]).filter((t): t is string => typeof t === 'string')
			: [],
		headerNames: [...headerNames]
	};
	for (const key of [
		'machineId',
		'nativeId',
		'cronExpr',
		'lastRunAt',
		'nextRunAt',
		'lastStatus',
		'commandFingerprint',
		'url',
		'expectBodyPrefix'
	] as const) {
		if (typeof raw[key] === 'string' || raw[key] === null) {
			job[key] = raw[key] ?? null;
		}
	}
	if (typeof raw['timeoutMs'] === 'number') job.timeoutMs = raw['timeoutMs'];
	if (typeof raw['timeoutSeconds'] === 'number') job.timeoutSeconds = raw['timeoutSeconds'];
	if (typeof raw['method'] === 'string') job.method = raw['method'];
	if (typeof raw['expectedStatus'] === 'number') job.expectedStatus = raw['expectedStatus'];
	if (typeof raw['lastStatusCode'] === 'number') job.lastStatusCode = raw['lastStatusCode'];
	if (typeof raw['jitterSeconds'] === 'number') job.jitterSeconds = raw['jitterSeconds'];
	if (raw['bodySet'] === true) job.bodySet = true;
	// A `body` field in a hand-edited export is dropped here (never parsed,
	// never serialised, never sent) — bodies are re-supplied on import.
	return job;
}

/** Parse + validate an export file's text. Throws ConfigError on malformed input. */
export function parseExportFile(text: string): RegistryExportFile {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text) as unknown;
	} catch {
		throw new ConfigError('Export file is not valid JSON.');
	}
	if (!isRecord(parsed)) throw new ConfigError('Export file must be a JSON object.');
	const version = parsed['version'];
	if (
		typeof version !== 'number' ||
		!(SUPPORTED_EXPORT_VERSIONS as readonly number[]).includes(version)
	) {
		throw new ConfigError(
			`Unsupported export version: ${String(version)} (supported: ${SUPPORTED_EXPORT_VERSIONS.join(', ')}).`
		);
	}
	if (!Array.isArray(parsed['jobs'])) throw new ConfigError('Export file has no jobs[] array.');
	const jobs = (parsed['jobs'] as unknown[]).map(toExportJob);
	const machines: ExportMachine[] = [];
	if (Array.isArray(parsed['machines'])) {
		for (const m of parsed['machines'] as unknown[]) {
			if (!isRecord(m) || typeof m['name'] !== 'string') continue;
			machines.push({
				id: typeof m['id'] === 'string' ? m['id'] : '',
				name: m['name'],
				os: typeof m['os'] === 'string' ? m['os'] : '',
				cliVersion: typeof m['cliVersion'] === 'string' ? m['cliVersion'] : '',
				lastSeenAt: typeof m['lastSeenAt'] === 'string' ? m['lastSeenAt'] : null,
				createdAt: typeof m['createdAt'] === 'string' ? m['createdAt'] : ''
			});
		}
	}
	return {
		version,
		exportedAt: typeof parsed['exportedAt'] === 'string' ? parsed['exportedAt'] : '',
		jobs,
		machines
	};
}

/** Serialise an export document (re-redacts header values defensively). */
export function serializeExport(data: RegistryExportFile): string {
	const clean: RegistryExportFile = {
		...data,
		jobs: data.jobs.map((j) => {
			const { headers: _droppedHeaders, ...rest } = j;
			return rest;
		})
	};
	return `${JSON.stringify(clean, null, 2)}\n`;
}

export interface SkippedExportJob {
	name: string;
	target: string;
	reason: string;
}

export interface ImportPlan {
	httpJobs: CreateHttpJobInput[];
	skipped: SkippedExportJob[];
}

/**
 * Plan an import: HTTP jobs become upsert-by-name create inputs (header names
 * are noted in the skip/report path by callers — values were never exported);
 * local/cloud rows are skipped with an explicit reason because they cannot be
 * recreated server-side by design (native scheduler / Cloudflare import owns
 * them). HTTP rows missing url/cronExpr are skipped too rather than failing.
 */
export function planImport(data: RegistryExportFile): ImportPlan {
	const httpJobs: CreateHttpJobInput[] = [];
	const skipped: SkippedExportJob[] = [];
	for (const job of data.jobs) {
		if (job.target === 'local') {
			skipped.push({
				name: job.name,
				target: job.target,
				reason:
					'local job — recreate it on its machine (quartu install + sync); commands never leave the machine'
			});
			continue;
		}
		if (job.target === 'cloud') {
			skipped.push({
				name: job.name,
				target: job.target,
				reason: 'cloud job — re-import it from its wrangler config (quartu import-cloudflare)'
			});
			continue;
		}
		if (job.target !== 'http') {
			skipped.push({
				name: job.name,
				target: job.target,
				reason: `unknown target "${job.target}"`
			});
			continue;
		}
		if (!job.url || !job.cronExpr) {
			skipped.push({
				name: job.name,
				target: job.target,
				reason: 'HTTP job is missing url/cronExpr in the export — cannot recreate it'
			});
			continue;
		}
		httpJobs.push({
			name: job.name,
			url: job.url,
			cronExpr: job.cronExpr,
			timezone: job.timezone ?? 'UTC',
			enabled: job.enabled !== false,
			...(typeof job.timeoutMs === 'number' ? { timeoutMs: job.timeoutMs } : {}),
			...(typeof job.timeoutSeconds === 'number' ? { timeoutSeconds: job.timeoutSeconds } : {}),
			...(job.expectBodyPrefix !== undefined ? { expectBodyPrefix: job.expectBodyPrefix } : {}),
			...(job.method ? { method: job.method } : {}),
			...(typeof job.expectedStatus === 'number' ? { expectedStatus: job.expectedStatus } : {}),
			...(typeof job.jitterSeconds === 'number' ? { jitterSeconds: job.jitterSeconds } : {})
		});
	}
	return { httpJobs, skipped };
}

/** Minimal client seam for import (the real QuartuClient satisfies it). */
export interface ImportClient {
	createHttpJob(input: CreateHttpJobInput): Promise<CreateHttpJobResponse>;
}

export interface ImportResult {
	created: string[];
	updated: string[];
	skipped: SkippedExportJob[];
	/** HTTP jobs whose export carried header names and/or a body — secrets must be re-supplied. */
	headerNamesOnly: string[];
}

/** Execute an import plan against a client, reporting created/updated/skipped honestly. */
export async function importExport(
	client: ImportClient,
	data: RegistryExportFile
): Promise<ImportResult> {
	const plan = planImport(data);
	const created: string[] = [];
	const updated: string[] = [];
	const headerNamesOnly: string[] = [];
	const byName = new Map(data.jobs.map((j) => [j.name, j]));
	for (const input of plan.httpJobs) {
		const src = byName.get(input.name);
		if ((src?.headerNames?.length ?? 0) > 0 || src?.bodySet === true)
			headerNamesOnly.push(input.name);
		const res = await client.createHttpJob(input);
		(res.created ? created : updated).push(res.job.name);
	}
	return { created, updated, skipped: plan.skipped, headerNamesOnly };
}
