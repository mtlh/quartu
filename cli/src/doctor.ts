import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import pc from 'picocolors';
import { QuartuApiError, QuartuClient } from './client.js';
import {
	defaultUserConfigDir,
	defaultUserConfigPath,
	loadMachineConfig,
	type MachineConfig
} from './config.js';
import { tryLoadState } from './state.js';
import type { CommandRunner } from './posix.js';

const MACHINE_CONFIG_CHECK = 'Machine config';
const SERVER_CHECK = 'Server /api/v1/me';

const execFileAsync = promisify(execFile);

export type DoctorStatus = 'pass' | 'warn' | 'fail';

export interface DoctorCheck {
	name: string;
	status: DoctorStatus;
	detail: string;
}

export interface DoctorResult {
	ok: boolean;
	configPath: string;
	serverUrl: string | null;
	machineName: string | null;
	checks: DoctorCheck[];
}

function nodeOk(version: string): boolean {
	const m = version.match(/^(\d+)\.(\d+)\.(\d+)/);
	if (!m) return false;
	const major = Number(m[1]);
	const minor = Number(m[2]);
	if (major > 22) return true;
	if (major === 22) return minor >= 12;
	return false;
}

function displayConfigPath(explicitPath?: string): string {
	const def = defaultUserConfigPath();
	if (!explicitPath) return def;
	const p = resolve(explicitPath);
	if (!existsSync(p)) return p;
	try {
		const raw = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>;
		return 'serverUrl' in raw ? p : def;
	} catch {
		return p;
	}
}

export async function runDoctor(
	opts: { configPath?: string; platform?: string; runner?: CommandRunner } = {}
): Promise<DoctorResult> {
	const checks: DoctorCheck[] = [];
	const configPath = displayConfigPath(opts.configPath);

	const nv = process.versions.node;
	checks.push({
		name: 'Node.js',
		status: nodeOk(nv) ? 'pass' : 'fail',
		detail: `v${nv} (requires >=22.12)`
	});

	let config: MachineConfig | null = null;
	try {
		config = loadMachineConfig(opts.configPath);
		checks.push({
			name: MACHINE_CONFIG_CHECK,
			status: 'pass',
			detail: `${config.machineName} @ ${config.serverUrl}`
		});
	} catch (e) {
		checks.push({
			name: MACHINE_CONFIG_CHECK,
			status: 'fail',
			detail: e instanceof Error ? e.message : String(e)
		});
	}

	// Native-scheduler probe and server probe are independent — run them
	// concurrently and push results in the original display order.
	const platform = opts.platform ?? process.platform;
	const schedulerCheck = async (): Promise<DoctorCheck> => {
		if (platform === 'win32') {
			try {
				await execFileAsync('schtasks', ['/query', '/fo', 'CSV'], {
					windowsHide: true,
					encoding: 'utf8',
					timeout: 15_000,
					maxBuffer: 4 * 1024 * 1024
				});
				return { name: 'schtasks', status: 'pass', detail: 'reachable' };
			} catch (e) {
				return {
					name: 'schtasks',
					status: 'fail',
					detail: e instanceof Error ? e.message : String(e)
				};
			}
		}
		if (platform === 'linux' || platform === 'darwin') {
			try {
				// Lazy: keep the crontab backend graph out of the doctor chunk
				// on Windows (same lazy pattern as main.ts actions).
				const { probeUserCrontab } = await import('./posix.js');
				await probeUserCrontab({ platform, runner: opts.runner });
				return { name: 'crontab', status: 'pass', detail: 'reachable' };
			} catch (e) {
				return {
					name: 'crontab',
					status: 'fail',
					detail: e instanceof Error ? e.message : String(e)
				};
			}
		}
		return {
			name: 'scheduler',
			status: 'warn',
			detail: `unsupported platform (${platform}) — scan/install unavailable`
		};
	};

	const serverCheck = async (): Promise<DoctorCheck> => {
		if (!config) {
			return { name: SERVER_CHECK, status: 'fail', detail: 'skipped — no valid config' };
		}
		const client = new QuartuClient({ serverUrl: config.serverUrl, token: config.token });
		try {
			const me = await client.me();
			return {
				name: SERVER_CHECK,
				status: 'pass',
				detail: me.machine
					? `token for machine "${me.machine.name}"`
					: 'reachable (no machine bound yet)'
			};
		} catch (e) {
			const msg =
				e instanceof QuartuApiError
					? `HTTP ${e.status || 'network'}: ${e.message}`
					: e instanceof Error
						? e.message
						: String(e);
			return { name: SERVER_CHECK, status: 'fail', detail: msg };
		}
	};

	const [schedulerResult, serverResult] = await Promise.all([schedulerCheck(), serverCheck()]);
	checks.push(schedulerResult, serverResult);

	const statePath = join(defaultUserConfigDir(), 'state.json');
	const state = tryLoadState(statePath);
	if (state?.syncedAt) {
		checks.push({
			name: 'Last sync',
			status: 'pass',
			detail: `${state.syncedAt} (${Object.keys(state.jobs).length} jobs)`
		});
	} else {
		checks.push({
			name: 'Last sync',
			status: 'warn',
			detail: 'no sync state yet — run `quartu sync`'
		});
	}

	const ok = checks.every((c) => c.status !== 'fail');
	return {
		ok,
		configPath,
		serverUrl: config?.serverUrl ?? null,
		machineName: config?.machineName ?? null,
		checks
	};
}

/** Exit code: 2 on config failure, 1 on other failures (incl. server), 0 ok. */
export function doctorExitCode(result: DoctorResult): number {
	const configCheck = result.checks.find((c) => c.name === MACHINE_CONFIG_CHECK);
	if (configCheck?.status === 'fail') return 2;
	if (result.checks.some((c) => c.status === 'fail')) return 1;
	return 0;
}

export function formatDoctor(result: DoctorResult): string {
	const lines: string[] = [];
	lines.push(pc.bold('Quartu doctor'));
	lines.push(`Config: ${result.configPath}`);
	for (const c of result.checks) {
		const mark =
			c.status === 'pass'
				? pc.green('PASS')
				: c.status === 'warn'
					? pc.yellow('WARN')
					: pc.red('FAIL');
		lines.push(`  [${mark}] ${c.name.padEnd(18)} ${c.detail}`);
	}
	lines.push(
		result.ok ? pc.green('All critical checks passed.') : pc.red('Some checks failed — see above.')
	);
	return lines.join('\n');
}
