import { describe, expect, it } from 'vitest';
import {
	buildPosixRunCommand,
	cronToCrontab,
	isQuartuCrontabLine,
	parseQuartuCrontab,
	quartuMarkerSegment,
	quartuNativeId,
	removeManagedCrontabEntry,
	renderManagedCrontabLine,
	sanitizeQuartuSegment,
	segmentFromQuartuRef,
	unsupportedPosixCronMessage,
	upsertManagedCrontabEntry,
	quotePosixArg
} from '../src/crontab.js';
import {
	CrontabError,
	installPosixEntry,
	isPosixPlatform,
	readUserCrontab,
	scanPosixTasks,
	uninstallPosixEntry,
	type CommandRunner,
	type CommandRunnerInput
} from '../src/posix.js';
import { nativeSchedulerLabel, scanNativeTasks } from '../src/scan-native.js';
import { toSyncJob } from '../src/scan-windows.js';
import { buildSpawnSpec, killProcessTree } from '../src/run.js';
import { runDoctor } from '../src/doctor.js';
import type { ChildProcess } from 'node:child_process';

const NIGHTLY_NATIVE_ID = 'quartu:nightly';
const NAMED_CRON = '0 9 * JAN MON';
const WEEKDAY_CRON = '15 9 * * 1-5';

const FOREIGN = [
	'# my backup',
	'PATH=/usr/local/bin',
	'0 2 * * * /usr/bin/foreign-backup # not quartu',
	'@daily /usr/bin/foreign-daily',
	'15 4 * * 1-5 /usr/bin/weekday-job --flag "# quartu:not-a-marker"',
	'',
	'# 0 5 * * * echo commented-foreign'
].join('\n');

describe('parseQuartuCrontab (opt-in discovery)', () => {
	it('discovers only trailing-marker entries and keeps foreign lines out', () => {
		const text = `${FOREIGN}\n0 3 * * * /home/me/bin/nightly # quartu:nightly\n`;
		const jobs = parseQuartuCrontab(text, { timezone: 'Europe/London' });
		expect(jobs).toHaveLength(1);
		expect(jobs[0]).toMatchObject({
			nativeId: NIGHTLY_NATIVE_ID,
			name: 'nightly',
			cronExpr: '0 3 * * *',
			timezone: 'Europe/London',
			command: '/home/me/bin/nightly',
			enabled: true,
			nativeSchedule: '0 3 * * *',
			scheduleType: 'crontab',
			nextRunAt: null,
			lastStatus: null
		});
	});

	it('imports nothing from a purely foreign crontab', () => {
		expect(parseQuartuCrontab(`${FOREIGN}\n`)).toEqual([]);
		expect(parseQuartuCrontab('')).toEqual([]);
	});

	it('treats a commented-out managed line as disabled', () => {
		const jobs = parseQuartuCrontab('# 30 1 * * * /bin/job # quartu:off-job\n');
		expect(jobs).toHaveLength(1);
		expect(jobs[0]?.enabled).toBe(false);
		expect(jobs[0]?.status).toBe('disabled');
		expect(jobs[0]?.cronExpr).toBe('30 1 * * *');
	});

	it('keeps extended-dialect schedules; non-dialect macros stay verbatim with null cron', () => {
		const jobs = parseQuartuCrontab(
			[
				'@daily /bin/daily # quartu:daily-job',
				'0 9 * JAN MON /bin/named # quartu:named-job',
				'@reboot /bin/boot # quartu:boot-job'
			].join('\n')
		);
		expect(jobs.map((j) => [j.name, j.cronExpr, j.nativeSchedule])).toEqual([
			['daily-job', '@daily', '@daily'],
			['named-job', NAMED_CRON, NAMED_CRON],
			['boot-job', null, '@reboot']
		]);
		expect(jobs[0]?.command).toBe('/bin/daily');
	});

	it('ignores env assignments and prose even when they mention the marker mid-line', () => {
		const jobs = parseQuartuCrontab(
			[
				'QUARTU_TOKEN=abc # quartu:env-job',
				'# quartu:prose-job is mentioned here',
				'0 3 * * * echo "# quartu:inside" done'
			].join('\n')
		);
		expect(jobs).toEqual([]);
	});

	it('toSyncJob is metadata-only (fingerprint, never the plaintext command)', () => {
		const [job] = parseQuartuCrontab('0 3 * * * /secret/path --token hunter2 # quartu:nightly\n');
		const sync = toSyncJob(job);
		expect(sync.commandFingerprint).toMatch(/^[0-9a-f]{64}$/);
		expect(JSON.stringify(sync)).not.toContain('/secret/path');
		expect(JSON.stringify(sync)).not.toContain('hunter2');
		expect(sync.nativeId).toBe(NIGHTLY_NATIVE_ID);
	});

	it('merges duplicate managed lines for one segment', () => {
		const jobs = parseQuartuCrontab(
			'0 3 * * * /bin/a # quartu:dup\n0 4 * * * /bin/a # quartu:dup\n'
		);
		expect(jobs).toHaveLength(1);
		expect(jobs[0]?.cronExpr).toBeNull();
		expect(jobs[0]?.nativeSchedule).toContain('0 3 * * *');
		expect(jobs[0]?.nativeSchedule).toContain('0 4 * * *');
	});
});

describe('crontab render/upsert/remove safety', () => {
	it('render -> parse round-trip', () => {
		const line = renderManagedCrontabLine({
			segment: 'nightly',
			cronExpr: WEEKDAY_CRON,
			command: "'/usr/bin/node' '/opt/quartu/cli.js' run 'nightly'"
		});
		expect(line).toBe(
			"15 9 * * 1-5 '/usr/bin/node' '/opt/quartu/cli.js' run 'nightly' # quartu:nightly"
		);
		const [job] = parseQuartuCrontab(`${line}\n`);
		expect(job.cronExpr).toBe(WEEKDAY_CRON);
		expect(job.command).toContain("run 'nightly'");
	});

	it('upsert replaces only the same segment and preserves every foreign line verbatim', () => {
		const before = `${FOREIGN}\n0 3 * * * /old # quartu:hello\n0 3 * * * /other # quartu:hello-world\n# 0 3 * * * /old-disabled # quartu:hello\n`;
		const after = upsertManagedCrontabEntry(before, {
			segment: 'hello',
			cronExpr: '0 4 * * *',
			command: '/new'
		});
		// Foreign block untouched, other segment untouched, both old hello lines gone, one new line.
		expect(after.startsWith(`${FOREIGN}\n`)).toBe(true);
		expect(after).toContain('0 3 * * * /other # quartu:hello-world');
		expect(after).not.toContain('/old # quartu:hello');
		expect(after).not.toContain('/old-disabled');
		expect(after.match(/quartu:hello$/gm)).toHaveLength(1);
		expect(after).toContain('0 4 * * * /new # quartu:hello');
		expect(after.endsWith('\n')).toBe(true);
	});

	it('upsert into an empty crontab creates exactly one line', () => {
		expect(
			upsertManagedCrontabEntry('', { segment: 'a', cronExpr: '* * * * *', command: '/bin/a' })
		).toBe('* * * * * /bin/a # quartu:a\n');
	});

	it('remove deletes only exact-segment managed lines (enabled or disabled)', () => {
		const before = `${FOREIGN}\n0 3 * * * /x # quartu:hello\n# 0 3 * * * /y # quartu:hello\n0 3 * * * /z # quartu:hello-world\n`;
		const { text, removed } = removeManagedCrontabEntry(before, 'hello');
		expect(removed).toBe(2);
		expect(text).toBe(`${FOREIGN}\n0 3 * * * /z # quartu:hello-world\n`);
	});

	it('remove of an absent segment is a no-op and never touches foreign lines', () => {
		const { text, removed } = removeManagedCrontabEntry(`${FOREIGN}\n`, 'nope');
		expect(removed).toBe(0);
		expect(text).toBe(`${FOREIGN}\n`);
	});

	it('marker detection requires the trailing token', () => {
		expect(isQuartuCrontabLine('0 3 * * * cmd # quartu:hello')).toBe(true);
		expect(isQuartuCrontabLine('0 3 * * * cmd #quartu:hello')).toBe(true);
		expect(isQuartuCrontabLine('0 3 * * * echo "# quartu:hello"')).toBe(false);
		expect(isQuartuCrontabLine('# quartu:hello mentioned in prose')).toBe(false);
		expect(quartuMarkerSegment('0 3 * * * cmd # quartu:hello-world')).toBe('hello-world');
	});
});

describe('POSIX cron validation, segments, and quoting', () => {
	it('cronToCrontab accepts the full numeric dialect verbatim', () => {
		for (const expr of [
			'* * * * *',
			'*/15 * * * *',
			'0 3 * * *',
			WEEKDAY_CRON,
			'0 3 * 1 *',
			'30 4 29 2 *',
			'0 3 1 * 1', // dom+dow both restricted: native cron OR semantics
			'0 9-17 * * *'
		]) {
			expect(cronToCrontab(expr), expr).toBe(expr);
		}
	});

	it('cronToCrontab normalises the extended dialect (aliases, names, ?)', () => {
		expect(cronToCrontab('@daily')).toBe('0 0 * * *');
		expect(cronToCrontab('@weekly')).toBe('0 0 * * 0');
		expect(cronToCrontab(NAMED_CRON)).toBe('0 9 * 1 1');
		expect(cronToCrontab('0 9 ? * MON-FRI')).toBe('0 9 * * 1-5');
	});

	it('cronToCrontab rejects unmappable expressions', () => {
		for (const expr of [
			'@reboot',
			'0 9 L * *',
			'0 9 15W * *',
			'0 9 * * 5L',
			'0 9 * * 5#3',
			'0 3 * * * *',
			'61 * * * *',
			'0 3 * *'
		]) {
			expect(cronToCrontab(expr), expr).toBeNull();
		}
		expect(unsupportedPosixCronMessage('@reboot')).toContain(
			'unsupported cron for crontab install: @reboot'
		);
		expect(unsupportedPosixCronMessage('@reboot')).toContain('quartu sync');
	});

	it('sanitizes segments so they cannot escape the marker namespace', () => {
		expect(sanitizeQuartuSegment('nightly-backup')).toBe('nightly-backup');
		expect(sanitizeQuartuSegment('../evil thing#x')).toBe('evil-thing-x');
		expect(sanitizeQuartuSegment('...')).toBe('');
		expect(quartuNativeId('hello')).toBe('quartu:hello');
		expect(segmentFromQuartuRef('quartu:hello')).toBe('hello');
		expect(segmentFromQuartuRef('hello')).toBe('hello');
		expect(segmentFromQuartuRef('quartu:../evil')).toBe('evil');
	});

	it('quotes POSIX args and builds the scheduled run command', () => {
		expect(quotePosixArg('/home/a b/node')).toBe("'/home/a b/node'");
		expect(quotePosixArg("a'b")).toBe(`'a'\\''b'`);
		expect(
			buildPosixRunCommand({
				nodePath: '/usr/local/bin/node',
				cliEntry: '/opt/quartu/dist/cli.js',
				configPath: '/home/me/.quartu/config.json',
				id: 'nightly'
			})
		).toBe(
			"'/usr/local/bin/node' '/opt/quartu/dist/cli.js' -c '/home/me/.quartu/config.json' run 'nightly' --trigger scheduled"
		);
	});
});

/** Fake `crontab` binary: -l (optionally "no crontab"), - reads stdin. */
function fakeCrontab(initial: string | null): {
	runner: CommandRunner;
	get: () => string | null;
	calls: CommandRunnerInput[];
} {
	let stored: string | null = initial;
	const calls: CommandRunnerInput[] = [];
	const runner: CommandRunner = async (input) => {
		calls.push(input);
		if (input.args.length === 1 && input.args[0] === '-l') {
			if (stored === null) {
				throw new CrontabError('crontab -l failed (exit 1): no crontab for me', {
					stderr: 'no crontab for me'
				});
			}
			return { stdout: stored, stderr: '' };
		}
		if (input.args.length === 1 && input.args[0] === '-') {
			stored = input.input ?? '';
			return { stdout: '', stderr: '' };
		}
		throw new CrontabError(`unexpected crontab args: ${input.args.join(' ')}`);
	};
	return { runner, get: () => stored, calls };
}

describe.each(['linux', 'darwin'] as const)('simulated %s crontab backend', (platform) => {
	it('install -> scan -> reinstall -> uninstall round-trip preserves foreign lines', async () => {
		const fake = fakeCrontab(`${FOREIGN}\n`);
		const installed = await installPosixEntry(
			{
				segment: 'nightly',
				cronExpr: '0 3 * * *',
				command: "'/usr/bin/node' '/opt/cli.js' run 'nightly'"
			},
			{ platform, runner: fake.runner }
		);
		expect(installed).toMatchObject({
			segment: 'nightly',
			nativeId: NIGHTLY_NATIVE_ID,
			verified: true
		});
		expect(fake.get()).toBe(
			`${FOREIGN}\n0 3 * * * '/usr/bin/node' '/opt/cli.js' run 'nightly' # quartu:nightly\n`
		);

		const scanned = await scanPosixTasks({ platform, runner: fake.runner });
		expect(scanned).toHaveLength(1);
		expect(scanned[0]?.nativeId).toBe(NIGHTLY_NATIVE_ID);
		expect(scanned[0]?.cronExpr).toBe('0 3 * * *');

		// Dispatch agrees with the direct POSIX scan.
		const dispatched = await scanNativeTasks({ platform, runner: fake.runner });
		expect(dispatched.map((j) => j.nativeId)).toEqual([NIGHTLY_NATIVE_ID]);
		expect(nativeSchedulerLabel(platform)).toBe('user crontab');

		// Reinstall replaces in place (still exactly one managed line).
		await installPosixEntry(
			{ segment: 'nightly', cronExpr: '30 3 * * *', command: '/bin/new' },
			{ platform, runner: fake.runner }
		);
		expect(fake.get()?.match(/# quartu:nightly$/gm)).toHaveLength(1);
		expect(fake.get()).toContain('30 3 * * * /bin/new # quartu:nightly');

		// Uninstall removes only the managed line.
		const removed = await uninstallPosixEntry(
			{ id: NIGHTLY_NATIVE_ID },
			{ platform, runner: fake.runner }
		);
		expect(removed).toMatchObject({ segment: 'nightly', nativeId: NIGHTLY_NATIVE_ID, removed: 1 });
		expect(fake.get()).toBe(`${FOREIGN}\n`);

		// Second uninstall: exit-1 style CrontabError, crontab untouched.
		await expect(
			uninstallPosixEntry({ id: 'nightly' }, { platform, runner: fake.runner })
		).rejects.toMatchObject({ name: 'CrontabError' });
		expect(fake.get()).toBe(`${FOREIGN}\n`);
	});

	it('treats "no crontab" as empty and creates the first entry', async () => {
		const fake = fakeCrontab(null);
		expect(await readUserCrontab({ platform, runner: fake.runner })).toBe('');
		const installed = await installPosixEntry(
			{ segment: 'first', cronExpr: '* * * * *', command: '/bin/first' },
			{ platform, runner: fake.runner }
		);
		expect(installed.verified).toBe(true);
		expect(fake.get()).toBe('* * * * * /bin/first # quartu:first\n');
	});

	it('propagates non-"no crontab" read failures', async () => {
		const failing: CommandRunner = async () => {
			throw new CrontabError('crontab -l failed (exit 2): permission denied', {
				stderr: 'permission denied'
			});
		};
		await expect(readUserCrontab({ platform, runner: failing })).rejects.toThrow(
			/permission denied/
		);
		await expect(scanPosixTasks({ platform, runner: failing })).rejects.toThrow(
			/permission denied/
		);
	});

	it('rejects the POSIX backend on win32 (dispatch stays explicit)', async () => {
		expect(isPosixPlatform(platform)).toBe(true);
		const fake = fakeCrontab('');
		await expect(scanPosixTasks({ platform: 'win32', runner: fake.runner })).rejects.toMatchObject({
			name: 'CrontabError'
		});
		expect(nativeSchedulerLabel('win32')).toBe('Task Scheduler');
	});
});

describe('doctor on POSIX', () => {
	it('probes crontab instead of schtasks on linux/darwin', async () => {
		for (const platform of ['linux', 'darwin'] as const) {
			const fake = fakeCrontab('0 3 * * * /bin/x # quartu:x\n');
			const result = await runDoctor({ platform, runner: fake.runner });
			const check = result.checks.find((c) => c.name === 'crontab');
			expect(check, platform).toMatchObject({ status: 'pass', detail: 'reachable' });
			expect(result.checks.some((c) => c.name === 'schtasks')).toBe(false);
			expect(fake.calls[0]).toMatchObject({ file: 'crontab', args: ['-l'] });
		}
	});

	it('passes doctor when the user simply has no crontab yet', async () => {
		const fake = fakeCrontab(null);
		const result = await runDoctor({ platform: 'linux', runner: fake.runner });
		expect(result.checks.find((c) => c.name === 'crontab')?.status).toBe('pass');
	});

	it('fails doctor when crontab is broken', async () => {
		const failing: CommandRunner = async () => {
			throw new CrontabError('crontab -l failed: boom', { stderr: 'boom' });
		};
		const result = await runDoctor({ platform: 'darwin', runner: failing });
		const check = result.checks.find((c) => c.name === 'crontab');
		expect(check?.status).toBe('fail');
		expect(check?.detail).toContain('boom');
	});
});

describe('run on POSIX (spawn spec + tree kill)', () => {
	it('buildSpawnSpec uses /bin/sh -c detached on POSIX and shell on Windows', () => {
		expect(buildSpawnSpec('echo hi', 'linux')).toEqual({
			file: '/bin/sh',
			args: ['-c', 'echo hi'],
			shell: false,
			detached: true
		});
		expect(buildSpawnSpec('echo hi', 'darwin')).toEqual({
			file: '/bin/sh',
			args: ['-c', 'echo hi'],
			shell: false,
			detached: true
		});
		expect(buildSpawnSpec('echo hi', 'win32')).toEqual({
			file: 'echo hi',
			args: [],
			shell: true,
			detached: false
		});
	});

	it('killProcessTree on POSIX falls back to child.kill for a fake child', async () => {
		let killed = false;
		const fakeChild = {
			pid: undefined,
			kill: () => {
				killed = true;
				return true;
			}
		} as unknown as ChildProcess;
		await killProcessTree(fakeChild, 'linux');
		expect(killed).toBe(true);
	});
});
