import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	buildCreateArgs,
	buildDeleteArgs,
	buildHiddenTaskCommand,
	buildRunCommand,
	cronToSchtasks,
	hiddenRunnerDir,
	hiddenRunnerScriptPath,
	isQuartuTaskName,
	quoteWindowsArg,
	renderHiddenRunnerScript,
	resolveInstallJob,
	sanitizeTaskSegment,
	schtasksTaskName,
	unsupportedCronMessage
} from '../src/install.js';

const WEEKDAY_CRON = '0 3 * * 1-5';
const QUARTU_HELLO = '\\Quartu\\hello';

describe('cronToSchtasks', () => {
	it.each([
		['* * * * *', { sc: 'MINUTE', mo: 1, st: '00:00' }],
		['*/5 * * * *', { sc: 'MINUTE', mo: 5, st: '00:00' }],
		['*/1 * * * *', { sc: 'MINUTE', mo: 1, st: '00:00' }],
		['*/30 * * * *', { sc: 'MINUTE', mo: 30, st: '00:00' }],
		['0 3 * * *', { sc: 'DAILY', st: '03:00' }],
		['30 14 * * *', { sc: 'DAILY', st: '14:30' }],
		['15 9 * * 1,3', { sc: 'WEEKLY', d: 'MON,WED', st: '09:15' }],
		['0 0 * * 0', { sc: 'WEEKLY', d: 'SUN', st: '00:00' }],
		['0 0 * * 7', { sc: 'WEEKLY', d: 'SUN', st: '00:00' }],
		['0 6 * * 6', { sc: 'WEEKLY', d: 'SAT', st: '06:00' }],
		['30 2 1,15 * *', { sc: 'MONTHLY', d: '1,15', st: '02:30' }],
		['0 4 28 * *', { sc: 'MONTHLY', d: '28', st: '04:00' }],
		// Extended dialect: aliases/names/? normalise to their numeric equivalents.
		['@daily', { sc: 'DAILY', st: '00:00' }],
		['@midnight', { sc: 'DAILY', st: '00:00' }],
		['@weekly', { sc: 'WEEKLY', d: 'SUN', st: '00:00' }],
		['@monthly', { sc: 'MONTHLY', d: '1', st: '00:00' }],
		['0 3 * * MON', { sc: 'WEEKLY', d: 'MON', st: '03:00' }],
		['0 3 * * MON,WED', { sc: 'WEEKLY', d: 'MON,WED', st: '03:00' }],
		['0 3 * * 1', { sc: 'WEEKLY', d: 'MON', st: '03:00' }],
		['0 3 ? * *', { sc: 'DAILY', st: '03:00' }],
		['0 3 ? * MON', { sc: 'WEEKLY', d: 'MON', st: '03:00' }],
		['0 3 15 * ?', { sc: 'MONTHLY', d: '15', st: '03:00' }]
	])('maps %s', (expr, expected) => {
		expect(cronToSchtasks(expr)).toEqual(expected);
	});

	it.each([
		WEEKDAY_CRON, // dow range (numeric)
		'0 3 * * MON-FRI', // dow range (named) — refuses exactly like 1-5
		'0 3 1-10 * *', // dom range
		'0 3 * 1 *', // month restricted
		'0 3 * JAN *', // named month restricts the month exactly like 1
		'0 */2 * * *', // step in hour
		'*/5 9 * * *', // minute step with restricted hour
		'0 9-17 * * *', // hour range
		'0 3 1 * 1', // dom and dow both restricted
		'0 3 1 * MON', // dom and dow both restricted (named dow)
		'@yearly', // expands to a restricted month — like 0 0 1 1 *
		'@hourly', // expands to 0 * * * * — the minutely branch only takes * or */N minutes
		'0 3 L * *', // last-day special has no schtasks equivalent here
		'0 3 15W * *', // nearest-weekday special
		'0 3 * * 5#3', // nth-weekday special
		'0 3 * * FRIL', // last-weekday special (named)
		'0 3 * * * *', // 6 fields
		'0 3 * *', // 4 fields
		'60 3 * * *', // minute out of range
		'0 24 * * *', // hour out of range
		'0 3 32 * *', // dom out of range
		'0 3 * * 8', // dow out of range
		'*/0 * * * *', // zero step
		'*/7 * * * *', // step does not divide an hour: no exact cron-aligned schtasks form
		'*/45 * * * *', // same — Windows repeats continuously rather than resetting each hour
		'@reboot' // invalid alias
	])('returns null for unsupported %s', (expr) => {
		expect(cronToSchtasks(expr)).toBeNull();
	});
});

describe('task name sanitization', () => {
	it('prefixes the Quartu namespace', () => {
		expect(schtasksTaskName('hello')).toBe(QUARTU_HELLO);
	});

	it('strips path/illegal characters and leading dots/spaces', () => {
		expect(sanitizeTaskSegment('..\\evil:thing*?')).toBe('evil-thing');
		expect(sanitizeTaskSegment('  spaced  ')).toBe('spaced');
		expect(schtasksTaskName('\\Microsoft\\Windows\\Foo')).toBe('\\Quartu\\Microsoft-Windows-Foo');
	});

	it('falls back for an all-illegal id and stays in-namespace', () => {
		expect(schtasksTaskName('...')).toBe('\\Quartu\\quartu-job');
		expect(isQuartuTaskName(schtasksTaskName('...'))).toBe(true);
	});

	it('only recognises single-segment \\Quartu\\ names', () => {
		expect(isQuartuTaskName(QUARTU_HELLO)).toBe(true);
		expect(isQuartuTaskName('\\Microsoft\\Windows\\Foo')).toBe(false);
		expect(isQuartuTaskName('\\Quartu\\a\\b')).toBe(false);
		expect(isQuartuTaskName('Quartu\\hello')).toBe(false);
	});
});

describe('run command quoting', () => {
	it('quotes every token of the /tr value', () => {
		expect(quoteWindowsArg('C:\\Program Files\\node.exe')).toBe('"C:\\Program Files\\node.exe"');
		const tr = buildRunCommand({
			nodePath: 'C:\\Program Files\\nodejs\\node.exe',
			cliEntry: 'C:\\tools\\quartu\\dist\\cli.js',
			configPath: 'C:\\Users\\me\\.quartu\\config.json',
			id: 'hello'
		});
		// Installed tasks are invoked by Task Scheduler, so the run is scheduled.
		expect(tr).toBe(
			'"C:\\Program Files\\nodejs\\node.exe" "C:\\tools\\quartu\\dist\\cli.js" -c "C:\\Users\\me\\.quartu\\config.json" run "hello" --trigger scheduled'
		);
	});

	it('honours an explicit manual trigger', () => {
		const tr = buildRunCommand({
			nodePath: 'node',
			cliEntry: 'cli.js',
			configPath: 'cfg.json',
			id: 'hello',
			trigger: 'manual'
		});
		expect(tr.endsWith('run "hello" --trigger manual')).toBe(true);
	});

	it('encodes embedded quotes so they cannot break the token', () => {
		expect(quoteWindowsArg('a"b')).toBe('"a%22b"');
	});
});

describe('hidden background runner', () => {
	it('puts the per-job launcher under the Quartu tasks directory', () => {
		const configDir = 'C:\\Users\\me\\.quartu';
		expect(hiddenRunnerDir(configDir)).toBe(join(configDir, 'tasks'));
		expect(hiddenRunnerScriptPath('hello', configDir)).toBe(join(configDir, 'tasks', 'hello.vbs'));
		expect(hiddenRunnerScriptPath('../evil', 'C:\\cfg')).toBe(join('C:\\cfg', 'tasks', 'evil.vbs'));
	});

	it('runs the launcher through wscript.exe (GUI subsystem, no console window)', () => {
		expect(buildHiddenTaskCommand('C:\\Users\\me\\.quartu\\tasks\\hello.vbs')).toBe(
			'wscript.exe //B //Nologo "C:\\Users\\me\\.quartu\\tasks\\hello.vbs"'
		);
	});

	it('renders a hidden, waiting VBS launcher that propagates the exit code', () => {
		const script = renderHiddenRunnerScript(
			'"C:\\Program Files\\nodejs\\node.exe" "cli.js" -c "cfg" run "hello" --trigger scheduled'
		);
		expect(script).toContain('shell.Run("');
		expect(script).toContain(', 0, True');
		expect(script).toContain('WScript.Quit code');
		// Embedded quotes in the command are doubled for VBScript string literals.
		expect(script).toContain('""C:\\Program Files\\nodejs\\node.exe""');
	});
});

describe('schtasks arg construction', () => {
	it('builds a daily /create with /f overwrite', () => {
		expect(
			buildCreateArgs({
				taskName: QUARTU_HELLO,
				tr: '"node" "cli.js" -c "cfg" run "hello"',
				schedule: { sc: 'DAILY', st: '03:00' }
			})
		).toEqual([
			'/create',
			'/tn',
			QUARTU_HELLO,
			'/tr',
			'"node" "cli.js" -c "cfg" run "hello"',
			'/sc',
			'DAILY',
			'/st',
			'03:00',
			'/f'
		]);
	});

	it('builds a minutely /create with /mo and an aligned /st 00:00', () => {
		const args = buildCreateArgs({
			taskName: '\\Quartu\\x',
			tr: 't',
			schedule: { sc: 'MINUTE', mo: 5, st: '00:00' }
		});
		expect(args).toEqual([
			'/create',
			'/tn',
			'\\Quartu\\x',
			'/tr',
			't',
			'/sc',
			'MINUTE',
			'/mo',
			'5',
			'/st',
			'00:00',
			'/f'
		]);
	});

	it('builds a delete confined to the given task name', () => {
		expect(buildDeleteArgs(QUARTU_HELLO)).toEqual(['/delete', '/tn', QUARTU_HELLO, '/f']);
	});
});

describe('resolveInstallJob / messages', () => {
	it('prefers project jobs, falls back to snapshot cronExpr', () => {
		const projectJobs = [{ id: 'hello', name: 'Hello', cron: '0 3 * * *', cmd: 'echo hi' }];
		expect(resolveInstallJob('hello', { projectJobs, state: null })).toEqual({
			id: 'hello',
			name: 'Hello',
			cronExpr: '0 3 * * *'
		});
		const state = {
			version: 1 as const,
			machineId: null,
			syncedAt: null,
			serverUrl: null,
			jobs: {
				'\\Native\\Job': {
					nativeId: '\\Native\\Job',
					name: 'Job',
					cronExpr: '0 5 * * *',
					timezone: 'UTC',
					command: 'x.exe',
					enabled: true,
					source: 'imported' as const,
					target: 'local' as const,
					nextRunAt: null,
					lastStatus: null
				}
			},
			jobIds: {}
		};
		expect(resolveInstallJob('\\Native\\Job', { projectJobs: [], state })?.cronExpr).toBe(
			'0 5 * * *'
		);
		expect(resolveInstallJob('nope', { projectJobs, state })).toBeNull();
	});

	it('unsupported message names the expr and the manual path', () => {
		expect(unsupportedCronMessage(WEEKDAY_CRON)).toContain(
			'unsupported cron for schtasks install: 0 3 * * 1-5'
		);
		expect(unsupportedCronMessage(WEEKDAY_CRON)).toContain('quartu sync');
	});
});
