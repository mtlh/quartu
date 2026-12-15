import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';

/**
 * Dependency-free basics (config paths, env expansion, ConfigError) split
 * out of config.ts so hot paths (`list --json` with no config, the API
 * client, state) can use them without loading Zod. config.ts re-exports
 * everything here for existing importers.
 */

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

export function machineOsLabel(): string {
	return `${process.platform} ${process.arch}`;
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
