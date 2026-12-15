import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';

export { CLI_VERSION } from './version.js';

export class ConfigError extends Error {
	readonly code = 2 as const;
	constructor(message: string) {
		super(message);
		this.name = 'ConfigError';
	}
}

/** Expand ${QUARTU_*} references only. Other ${...} are left untouched. */
export function expandEnvVars(
	value: string,
	env: Record<string, string | undefined> = process.env
): string {
	return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) => {
		if (!name.startsWith('QUARTU_')) return match;
		const v = env[name];
		return v === undefined ? match : v;
	});
}

export function expandEnvInRecord(
	record: Record<string, string>,
	env: Record<string, string | undefined> = process.env
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(record)) out[k] = expandEnvVars(v, env);
	return out;
}

export function defaultUserConfigDir(
	env: Record<string, string | undefined> = process.env
): string {
	if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, 'quartu');
	if (process.platform === 'win32' && env.USERPROFILE) return join(env.USERPROFILE, '.quartu');
	const home = env.HOME ?? homedir();
	return join(home, '.quartu');
}

export function defaultUserConfigPath(
	env: Record<string, string | undefined> = process.env
): string {
	return join(defaultUserConfigDir(env), 'config.json');
}

const machineConfigSchema = z.object({
	serverUrl: z
		.string()
		.trim()
		.transform((s) => s.replace(/\/+$/, ''))
		.pipe(z.string().url()),
	token: z.string().trim().min(1),
	machineName: z.string().trim().min(1),
	cliVersion: z.string().trim().optional()
});

export type MachineConfig = z.output<typeof machineConfigSchema>;

export function parseMachineConfig(
	raw: unknown,
	env: Record<string, string | undefined> = process.env
): MachineConfig {
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new ConfigError('Machine config must be a JSON object.');
	}
	const obj = raw as Record<string, unknown>;
	const expanded: Record<string, unknown> = { ...obj };
	for (const key of ['serverUrl', 'token', 'machineName', 'cliVersion']) {
		const v = obj[key];
		if (typeof v === 'string') expanded[key] = expandEnvVars(v, env);
	}
	const result = machineConfigSchema.safeParse(expanded);
	if (!result.success) {
		const issues = result.error.issues
			.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
			.join('; ');
		throw new ConfigError(`Invalid machine config: ${issues}`);
	}
	return result.data;
}

export function isMachineConfigShape(raw: unknown): boolean {
	return (
		raw !== null &&
		typeof raw === 'object' &&
		!Array.isArray(raw) &&
		'serverUrl' in (raw as Record<string, unknown>) &&
		'token' in (raw as Record<string, unknown>)
	);
}

export function isProjectConfigShape(raw: unknown): boolean {
	return (
		raw !== null &&
		typeof raw === 'object' &&
		!Array.isArray(raw) &&
		Array.isArray((raw as Record<string, unknown>).jobs)
	);
}

function readJsonFile(path: string): unknown {
	let text: string;
	try {
		text = readFileSync(path, 'utf8');
	} catch {
		throw new ConfigError(`Cannot read config file: ${path}`);
	}
	try {
		return JSON.parse(text.replace(/^\uFEFF/, '')) as unknown;
	} catch (e) {
		throw new ConfigError(`Invalid JSON in ${path}: ${e instanceof Error ? e.message : String(e)}`);
	}
}

export function loadMachineConfigAt(path: string): MachineConfig {
	if (!existsSync(path)) throw new ConfigError(`Machine config not found: ${path}`);
	return parseMachineConfig(readJsonFile(path));
}

/**
 * Load machine config. If `explicitPath` points at a machine-shaped file it is
 * used; otherwise (project file or undefined) the user config is used.
 */
export function loadMachineConfig(explicitPath?: string): MachineConfig {
	if (explicitPath) {
		const p = resolve(explicitPath);
		if (!existsSync(p)) throw new ConfigError(`Config file not found: ${p}`);
		const raw = readJsonFile(p);
		if (isMachineConfigShape(raw)) return parseMachineConfig(raw);
		if (isProjectConfigShape(raw)) return loadMachineConfigAt(defaultUserConfigPath());
		throw new ConfigError(`Config file ${p} has neither serverUrl/token nor jobs.`);
	}
	const def = defaultUserConfigPath();
	if (!existsSync(def)) {
		throw new ConfigError(
			`Machine config not found at ${def}. Run \`quartu init --server <url> --token <token> --name <machineName>\` first.`
		);
	}
	return loadMachineConfigAt(def);
}

export function tryLoadMachineConfig(explicitPath?: string): MachineConfig | null {
	try {
		return loadMachineConfig(explicitPath);
	} catch {
		return null;
	}
}

export function writeMachineConfig(path: string, config: MachineConfig): void {
	const dir = dirname(resolve(path));
	mkdirSync(dir, { recursive: true });
	const body = `${JSON.stringify(config, null, 2)}\n`;
	writeFileSync(resolve(path), body, { encoding: 'utf8', mode: 0o600 });
}

const projectJobSchema = z.object({
	id: z.string().trim().min(1),
	name: z.string().trim().min(1),
	cron: z.string().trim().min(1),
	cmd: z.string().trim().min(1),
	cwd: z.string().optional(),
	env: z.record(z.string(), z.string()).optional()
});

const projectConfigSchema = z.object({
	jobs: z.array(projectJobSchema).default([])
});

export type ProjectJob = z.output<typeof projectJobSchema>;
export type ProjectConfig = z.output<typeof projectConfigSchema>;

export function parseProjectConfig(raw: unknown): ProjectConfig {
	const result = projectConfigSchema.safeParse(raw);
	if (!result.success) {
		const issues = result.error.issues
			.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
			.join('; ');
		throw new ConfigError(`Invalid project config: ${issues}`);
	}
	return result.data;
}

export function findProjectConfigFile(startDir?: string): string | null {
	let dir = resolve(startDir ?? process.cwd());
	for (;;) {
		const candidate = join(dir, '.quartu.json');
		if (existsSync(candidate)) return candidate;
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

/** Load project config from explicit path (if project-shaped) or by walking up. */
export function loadProjectConfig(
	explicitPath?: string,
	startDir?: string
): { path: string; config: ProjectConfig } | null {
	if (explicitPath) {
		const p = resolve(explicitPath);
		if (!existsSync(p)) throw new ConfigError(`Config file not found: ${p}`);
		const raw = readJsonFile(p);
		if (isProjectConfigShape(raw)) return { path: p, config: parseProjectConfig(raw) };
		return null;
	}
	const found = findProjectConfigFile(startDir);
	if (!found) return null;
	return { path: found, config: parseProjectConfig(readJsonFile(found)) };
}

export function machineOsLabel(): string {
	return `${process.platform} ${process.arch}`;
}

/** Project file `quartu add` writes to: walked-up .quartu.json, else ./ .quartu.json. */
export function defaultProjectConfigPath(startDir?: string): string {
	return findProjectConfigFile(startDir) ?? join(resolve(startDir ?? process.cwd()), '.quartu.json');
}

function readProjectRaw(path: string): Record<string, unknown> {
	if (!existsSync(path)) return { jobs: [] };
	const raw = readJsonFile(path);
	if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
		throw new ConfigError(`Invalid project config: ${path}`);
	}
	return raw as Record<string, unknown>;
}

function writeProjectRaw(path: string, raw: Record<string, unknown>): void {
	// Validate before writing so `quartu add/remove` can never corrupt the file.
	parseProjectConfig(raw);
	mkdirSync(dirname(resolve(path)), { recursive: true });
	writeFileSync(resolve(path), `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
}

/**
 * Add (or with `replace`, overwrite) a job in a project .quartu.json.
 * Other top-level keys and other jobs are preserved. Throws ConfigError
 * when the id already exists and `replace` is false.
 */
export function upsertProjectJob(
	path: string,
	job: ProjectJob,
	opts: { replace?: boolean } = {}
): { path: string; replaced: boolean } {
	const raw = readProjectRaw(path);
	const jobs = Array.isArray(raw.jobs) ? (raw.jobs as Array<Record<string, unknown>>) : [];
	const existing = jobs.findIndex((j) => j.id === job.id);
	if (existing >= 0 && !opts.replace) {
		throw new ConfigError(
			`Job "${job.id}" already exists in ${path}. Use --force to overwrite it.`
		);
	}
	const entry: Record<string, unknown> = { id: job.id, name: job.name, cron: job.cron, cmd: job.cmd };
	if (job.cwd !== undefined) entry.cwd = job.cwd;
	if (job.env !== undefined) entry.env = job.env;
	if (existing >= 0) jobs[existing] = entry;
	else jobs.push(entry);
	raw.jobs = jobs;
	writeProjectRaw(path, raw);
	return { path, replaced: existing >= 0 };
}

/** Remove a job (by id, or name) from a project .quartu.json. Returns the removed job, if any. */
export function removeProjectJob(path: string, idOrName: string): ProjectJob | null {
	if (!existsSync(path)) return null;
	const raw = readProjectRaw(path);
	const jobs = Array.isArray(raw.jobs) ? (raw.jobs as Array<Record<string, unknown>>) : [];
	const idx = jobs.findIndex((j) => j.id === idOrName || j.name === idOrName);
	if (idx < 0) return null;
	const [removed] = jobs.splice(idx, 1);
	raw.jobs = jobs;
	writeProjectRaw(path, raw);
	return parseProjectConfig({ jobs: [removed] }).jobs[0] ?? null;
}
