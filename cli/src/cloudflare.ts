import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { CloudSyncJobInput } from './client.js';
import { ConfigError } from './config.js';

export type CloudflareJob = CloudSyncJobInput;

export const WRANGLER_FILENAMES = new Set(['wrangler.toml', 'wrangler.jsonc', 'wrangler.json']);

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.svelte-kit', '.wrangler']);
const MAX_DEPTH = 8;

/** Strip // and /* *\/ comments outside strings, then trailing commas outside strings. */
export function stripJsoncComments(text: string): string {
	let out = '';
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		const next = text[i + 1] ?? '';
		if (inString) {
			out += ch;
			if (ch === '\\') {
				out += next;
				i++;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
		} else if (ch === '/' && next === '/') {
			while (i < text.length && text[i] !== '\n') i++;
			if (i < text.length) out += '\n';
		} else if (ch === '/' && next === '*') {
			i += 2;
			while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
				if (text[i] === '\n') out += '\n';
				i++;
			}
			i++; // consume the closing '/' on the next iteration step
			out += ' ';
		} else {
			out += ch;
		}
	}
	return out;
}

function stripTrailingCommas(text: string): string {
	let out = '';
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (inString) {
			out += ch;
			if (ch === '\\') {
				out += text[i + 1] ?? '';
				i++;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
			continue;
		}
		if (ch === ',') {
			let j = i + 1;
			while (j < text.length && /\s/.test(text[j])) j++;
			const after = text[j] ?? '';
			if (after === '}' || after === ']') continue; // drop trailing comma
		}
		out += ch;
	}
	return out;
}

/** Parse wrangler.json / wrangler.jsonc text (comments + trailing commas tolerated). */
export function parseWranglerJsonc(text: string): unknown {
	const cleaned = stripTrailingCommas(stripJsoncComments(text.replace(/^\uFEFF/, '')));
	try {
		return JSON.parse(cleaned) as unknown;
	} catch (e) {
		throw new Error(`invalid wrangler JSON/JSONC: ${e instanceof Error ? e.message : String(e)}`, {
			cause: e
		});
	}
}

export function extractCronsFromJsonConfig(config: unknown): string[] {
	if (config === null || typeof config !== 'object' || Array.isArray(config)) return [];
	const triggers = (config as Record<string, unknown>).triggers;
	if (triggers === null || typeof triggers !== 'object' || Array.isArray(triggers)) return [];
	const crons = (triggers as Record<string, unknown>).crons;
	if (!Array.isArray(crons)) return [];
	const out: string[] = [];
	for (const c of crons) {
		if (typeof c === 'string' && c.trim().length > 0) out.push(c.trim());
	}
	return out;
}

export function extractWorkerNameFromJson(config: unknown): string | null {
	if (config === null || typeof config !== 'object' || Array.isArray(config)) return null;
	const name = (config as Record<string, unknown>).name;
	return typeof name === 'string' && name.trim().length > 0 ? name.trim() : null;
}

function stripTomlComment(line: string): string {
	let quote: string | null = null;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (quote) {
			if (ch === quote) quote = null;
		} else if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '#') {
			return line.slice(0, i);
		}
	}
	return line;
}

function tomlLines(text: string): string[] {
	return text
		.replace(/^\uFEFF/, '')
		.split(/\r?\n/)
		.map((l) => stripTomlComment(l));
}

/** Top-level TOML `name = "..."` (before any [section]), or null. */
export function extractWorkerNameFromToml(text: string): string | null {
	for (const raw of tomlLines(text)) {
		const line = raw.trim();
		if (line.length === 0) continue;
		if (line.startsWith('[')) break;
		const m = line.match(/^name\s*=\s*(?:"(?<double>[^"]*)"|'(?<single>[^']*)')/);
		if (m) {
			const groups: Record<string, string | undefined> = m.groups ?? {};
			const value = (groups.double ?? groups.single ?? '').trim();
			return value.length > 0 ? value : null;
		}
	}
	return null;
}

/** Extract `crons = [...]` under [triggers] from wrangler.toml text. */
export function parseWranglerTomlCrons(text: string): string[] {
	const lines = tomlLines(text);
	let inTriggers = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		const section = line.match(/^\[\[?\s*([^\]]+?)\s*\]\]?/);
		if (section) {
			inTriggers = section[1].trim() === 'triggers';
			continue;
		}
		if (!inTriggers) continue;
		const start = line.match(/^crons\s*=\s*\[/);
		if (!start) continue;
		// Accumulate until the closing bracket (crons contain no ']' themselves).
		let joined = line.slice(line.indexOf('['));
		while (!joined.includes(']') && i + 1 < lines.length) {
			i++;
			joined += `\n${lines[i]}`;
		}
		const inside = joined.slice(joined.indexOf('[') + 1, joined.indexOf(']'));
		const out: string[] = [];
		for (const m of inside.matchAll(/"(?<double>[^"]*)"|'(?<single>[^']*)'/g)) {
			const groups: Record<string, string | undefined> = m.groups ?? {};
			const value = (groups.double ?? groups.single ?? '').trim();
			if (value.length > 0) out.push(value);
		}
		return out;
	}
	return [];
}

function fallbackWorkerName(path: string): string {
	const dir = basename(dirname(path));
	return dir && dir !== '.' ? dir : 'worker';
}

export function jobsFromWranglerConfig(path: string, text: string): CloudflareJob[] {
	let workerName: string | null;
	let crons: string[];
	if (path.toLowerCase().endsWith('.toml')) {
		workerName = extractWorkerNameFromToml(text);
		crons = parseWranglerTomlCrons(text);
	} else {
		const config = parseWranglerJsonc(text);
		workerName = extractWorkerNameFromJson(config);
		crons = extractCronsFromJsonConfig(config);
	}
	const worker = workerName ?? fallbackWorkerName(path);
	const seen = new Set<string>();
	const jobs: CloudflareJob[] = [];
	for (const cron of crons) {
		const nativeId = `${worker}:${cron}`;
		if (seen.has(nativeId)) continue;
		seen.add(nativeId);
		jobs.push({
			nativeId,
			name: worker,
			cronExpr: cron,
			timezone: 'UTC',
			target: 'cloud',
			source: 'cloudflare',
			enabled: true
		});
	}
	return jobs;
}

function walkDir(dir: string, depth: number, out: string[]): void {
	if (depth > MAX_DEPTH) return;
	let entries;
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	entries.sort((a, b) => a.name.localeCompare(b.name));
	for (const entry of entries) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (SKIP_DIRS.has(entry.name.toLowerCase())) continue;
			walkDir(full, depth + 1, out);
		} else if (entry.isFile() && WRANGLER_FILENAMES.has(entry.name.toLowerCase())) {
			out.push(full);
		}
	}
}

/** Find wrangler config files under the given roots (files or directories), sorted + deduped. */
export function findWranglerConfigs(roots: string[]): string[] {
	const found = new Set<string>();
	for (const root of roots) {
		const p = resolve(root);
		if (!existsSync(p)) throw new ConfigError(`Path not found: ${root}`);
		if (statSync(p).isDirectory()) {
			const collected: string[] = [];
			walkDir(p, 0, collected);
			for (const f of collected) found.add(f);
		} else if (WRANGLER_FILENAMES.has(basename(p).toLowerCase())) {
			found.add(p);
		}
	}
	return [...found].sort();
}

export interface CollectCloudflareResult {
	files: string[];
	jobs: CloudflareJob[];
}

export function collectCloudflareJobs(
	roots: string[],
	onWarning?: (message: string) => void
): CollectCloudflareResult {
	const files = findWranglerConfigs(roots);
	const jobs: CloudflareJob[] = [];
	const seen = new Set<string>();
	for (const file of files) {
		let text: string;
		try {
			text = readFileSync(file, 'utf8');
		} catch (e) {
			onWarning?.(`skipping ${file}: cannot read (${e instanceof Error ? e.message : String(e)})`);
			continue;
		}
		try {
			for (const job of jobsFromWranglerConfig(file, text)) {
				if (seen.has(job.nativeId)) continue;
				seen.add(job.nativeId);
				jobs.push(job);
			}
		} catch (e) {
			onWarning?.(`skipping ${file}: ${e instanceof Error ? e.message : String(e)}`);
		}
	}
	return { files, jobs };
}
