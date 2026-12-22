import { describe, expect, it } from 'vitest';
import {
	isQuartuWrapperTaskId,
	parseCsv,
	parseSchtasksCsv,
	scheduleToCron,
	toSyncJob
} from '../src/scan-windows.js';

const EVERY_DAY = 'Every 1 day(s)';
const AT_LOGON = 'At logon time';
const QUARTU_HELLO = '\\Quartu\\hello';
const SCHEDULING_UNAVAILABLE = 'Scheduling data is not available in this format.';
const ONE_TIME_ONLY_MINUTE = 'One Time Only, Minute ';

describe('parseCsv', () => {
	it('handles quoted commas and escaped quotes', () => {
		const rows = parseCsv('"a,b","say ""hi""",plain\r\n"x","y,z","w"\r\n');
		expect(rows).toEqual([
			['a,b', 'say "hi"', 'plain'],
			['x', 'y,z', 'w']
		]);
	});

	it('handles embedded newlines in quoted fields', () => {
		const rows = parseCsv('"line1\nline2",b\n');
		expect(rows).toEqual([['line1\nline2', 'b']]);
	});

	it('parses the real schtasks header shape', () => {
		const csv =
			'"HostName","TaskName","Next Run Time","Status","Task To Run","Last Result","Schedule","Schedule Type","Start Time","Days"\r\n' +
			'"BOX","\\My Task","N/A","Disabled","""C:\\Program Files\\x.exe"" /arg,1","0","N/A","Daily ","03:00:00","Every 1 day(s)"\r\n';
		const rows = parseCsv(csv);
		expect(rows[1]?.[4]).toContain('C:\\Program Files\\x.exe');
		expect(rows[1]?.[4]).toContain('/arg,1');
	});
});

function csvWith(rows: Array<Record<string, string>>): string {
	const headers = [
		'TaskName',
		'Next Run Time',
		'Status',
		'Scheduled Task State',
		'Task To Run',
		'Last Result',
		'Last Run Time',
		'Schedule',
		'Schedule Type',
		'Start Time',
		'Start Date',
		'Days',
		'Months',
		'Repeat: Every'
	];
	const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
	const lines = [headers.map(esc).join(',')];
	for (const r of rows) lines.push(headers.map((h) => esc(r[h] ?? '')).join(','));
	return lines.join('\r\n') + '\r\n';
}

describe('parseSchtasksCsv -> jobs', () => {
	it('maps a daily enabled task to a cron expression', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: '\\Quartu\\Backup Nightly',
					'Next Run Time': '19/12/2026 03:00:00',
					Status: 'Ready',
					'Scheduled Task State': 'Enabled',
					'Task To Run': '"C:\\backup.exe"',
					'Last Result': '0',
					Schedule: SCHEDULING_UNAVAILABLE,
					'Schedule Type': 'Daily ',
					'Start Time': '03:00:00',
					Days: EVERY_DAY
				}
			])
		);
		expect(jobs).toHaveLength(1);
		expect(jobs[0]?.name).toBe('Backup Nightly');
		expect(jobs[0]?.enabled).toBe(true);
		expect(jobs[0]?.cronExpr).toBe('0 3 * * *');
		expect(jobs[0]?.command).toBe('"C:\\backup.exe"');
		expect(jobs[0]?.lastStatus).toBe('ok');
		expect(jobs[0]?.nextRunAt).not.toBeNull();
	});

	it('maps a disabled task to enabled=false', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: '\\Quartu\\Disabled One',
					Status: 'Disabled',
					'Scheduled Task State': 'Disabled',
					'Task To Run': 'x.exe',
					'Schedule Type': 'Daily ',
					'Start Time': '01:30:00',
					Days: EVERY_DAY
				}
			])
		);
		expect(jobs[0]?.enabled).toBe(false);
		expect(jobs[0]?.cronExpr).toBe('30 1 * * *');
	});

	it('skips repeated schtasks header rows and merges duplicate task rows', () => {
		const one = csvWith([
			{
				TaskName: '\\Quartu\\Real Task',
				Status: 'Ready',
				'Task To Run': 'x.exe',
				'Schedule Type': 'Daily ',
				'Start Time': '04:00:00',
				Days: EVERY_DAY
			}
		]);
		const lines = one.trim().split('\r\n');
		const withRepeatedHeader = `${lines[0]}\r\n${lines[1]}\r\n${lines[0]}\r\n${lines[1]}\r\n`;
		const jobs = parseSchtasksCsv(withRepeatedHeader);
		expect(jobs).toHaveLength(1);
		expect(jobs[0]?.nativeId).toBe('\\Quartu\\Real Task');
		expect(jobs[0]?.cronExpr).toBe('0 4 * * *');
	});

	it('merges multi-trigger rows for one task (schtasks repeats per trigger)', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: '\\Quartu\\Multi Trigger',
					Status: 'Ready',
					'Task To Run': 'x.exe',
					'Schedule Type': 'Daily ',
					'Start Time': '04:00:00',
					Days: EVERY_DAY,
					'Next Run Time': '17/12/2026 04:00:00'
				},
				{
					TaskName: '\\Quartu\\Multi Trigger',
					Status: 'Ready',
					'Task To Run': 'x.exe',
					'Schedule Type': 'Weekly ',
					'Start Time': '09:00:00',
					Days: 'Monday',
					'Next Run Time': '16/12/2026 09:00:00'
				}
			])
		);
		expect(jobs).toHaveLength(1);
		// Differing triggers cannot be one cron: keep null + preserve both schedules.
		expect(jobs[0]?.cronExpr).toBeNull();
		expect(jobs[0]?.nativeSchedule).toContain('Daily');
		expect(jobs[0]?.nativeSchedule).toContain('Weekly');
		// Earliest next run wins.
		expect(jobs[0]?.nextRunAt).toContain('2026-12-16');
	});

	it('drops a stale next run that is before or equal to the last run', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: '\\Quartu\\One Shot',
					'Next Run Time': '22/12/2026 01:25:00',
					'Last Run Time': '22/12/2026 01:55:00',
					Status: 'Ready',
					'Scheduled Task State': 'Enabled',
					'Task To Run': 'x.exe',
					Schedule: SCHEDULING_UNAVAILABLE,
					'Schedule Type': ONE_TIME_ONLY_MINUTE,
					'Start Time': '00:55:00'
				}
			])
		);
		expect(jobs[0]?.nextRunAt).toBeNull();
	});

	it('keeps a next run that is strictly after the last run', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: '\\Quartu\\Repeating',
					'Next Run Time': '22/12/2026 02:25:00',
					'Last Run Time': '22/12/2026 01:55:00',
					Status: 'Ready',
					'Scheduled Task State': 'Enabled',
					'Task To Run': 'x.exe',
					Schedule: SCHEDULING_UNAVAILABLE,
					'Schedule Type': ONE_TIME_ONLY_MINUTE,
					'Start Time': '00:55:00'
				}
			])
		);
		expect(jobs[0]?.nextRunAt).not.toBeNull();
	});

	it('maps the real schtasks repetition output to a cron expression', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: '\\Quartu\\orxon-audits',
					'Next Run Time': '22/12/2026 10:55:00',
					Status: 'Ready',
					'Scheduled Task State': 'Enabled',
					'Task To Run': 'wscript.exe //B launcher.vbs',
					'Last Result': '0',
					Schedule: SCHEDULING_UNAVAILABLE,
					'Schedule Type': ONE_TIME_ONLY_MINUTE,
					'Start Time': '00:55:00',
					'Repeat: Every': '0 Hour(s), 30 Minute(s)'
				}
			])
		);
		expect(jobs).toHaveLength(1);
		// An old unaligned task installed at :55 repeats at :25/:55 — preserved honestly.
		expect(jobs[0]?.cronExpr).toBe('25,55 * * * *');
	});

	it('maps clock-aligned minute repeats to */N exactly like the installed cron', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: '\\Quartu\\aligned',
					Status: 'Ready',
					'Scheduled Task State': 'Enabled',
					'Task To Run': 'x.exe',
					Schedule: SCHEDULING_UNAVAILABLE,
					'Schedule Type': ONE_TIME_ONLY_MINUTE,
					'Start Time': '00:00:00',
					'Repeat: Every': '0 Hour(s), 30 Minute(s)'
				},
				{
					TaskName: '\\Quartu\\every-minute',
					Status: 'Ready',
					'Scheduled Task State': 'Enabled',
					'Task To Run': 'y.exe',
					Schedule: SCHEDULING_UNAVAILABLE,
					'Schedule Type': ONE_TIME_ONLY_MINUTE,
					'Start Time': '00:00:00',
					'Repeat: Every': '0 Hour(s), 1 Minute(s)'
				}
			])
		);
		expect(jobs.map((j) => j.cronExpr)).toEqual(['*/30 * * * *', '* * * * *']);
	});

	it('preserves native schedule and null cron for non-cron triggers', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: '\\Quartu\\On Logon Task',
					Status: 'Ready',
					'Task To Run': 'x.exe',
					Schedule: AT_LOGON,
					'Schedule Type': AT_LOGON,
					'Start Time': 'N/A'
				}
			])
		);
		expect(jobs[0]?.cronExpr).toBeNull();
		expect(jobs[0]?.nativeSchedule).toContain(AT_LOGON);
	});

	it('imports only opt-in Quartu-prefixed tasks', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: QUARTU_HELLO,
					Status: 'Ready',
					'Task To Run': '"node" "cli.js" run "hello"',
					'Schedule Type': 'Daily ',
					'Start Time': '03:00:00',
					Days: EVERY_DAY
				},
				{
					TaskName: '\\quartu\\lower',
					Status: 'Ready',
					'Task To Run': 'x.exe',
					'Schedule Type': 'Daily ',
					'Start Time': '04:00:00',
					Days: EVERY_DAY
				},
				{
					TaskName: '\\Real Task',
					Status: 'Ready',
					'Task To Run': 'x.exe',
					'Schedule Type': 'Daily ',
					'Start Time': '05:00:00',
					Days: EVERY_DAY
				},
				{
					TaskName: '\\Microsoft\\Windows\\Foo',
					Status: 'Ready',
					'Task To Run': 'x.exe',
					'Schedule Type': 'Daily ',
					'Start Time': '06:00:00',
					Days: EVERY_DAY
				}
			])
		);
		expect(jobs.map((j) => j.nativeId)).toEqual([QUARTU_HELLO, '\\quartu\\lower']);
		// eslint-disable-next-line @typescript-eslint/no-deprecated -- compatibility alias intentionally covered
		expect(isQuartuWrapperTaskId(QUARTU_HELLO)).toBe(true);
		// eslint-disable-next-line @typescript-eslint/no-deprecated -- compatibility alias intentionally covered
		expect(isQuartuWrapperTaskId(' \\QUARTU\\x')).toBe(true);
		// eslint-disable-next-line @typescript-eslint/no-deprecated -- compatibility alias intentionally covered
		expect(isQuartuWrapperTaskId('\\QuartuX\\sneaky')).toBe(false);
		// eslint-disable-next-line @typescript-eslint/no-deprecated -- compatibility alias intentionally covered
		expect(isQuartuWrapperTaskId('\\Microsoft\\Windows\\Foo')).toBe(false);
	});

	it('toSyncJob includes nativeSchedule', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: '\\Quartu\\Sched Task',
					Status: 'Ready',
					'Task To Run': 'x.exe',
					Schedule: AT_LOGON,
					'Schedule Type': AT_LOGON,
					'Start Time': 'N/A'
				}
			])
		);
		const syncJob = toSyncJob(jobs[0]);
		expect(syncJob.nativeSchedule).toContain(AT_LOGON);
		expect(syncJob.nativeId).toBe('\\Quartu\\Sched Task');
		expect(syncJob.source).toBe('imported');
		expect(syncJob.target).toBe('local');
	});

	it('maps weekly tasks to a weekday cron', () => {
		const jobs = parseSchtasksCsv(
			csvWith([
				{
					TaskName: '\\Quartu\\Weekly Report',
					Status: 'Ready',
					'Task To Run': 'report.exe',
					'Schedule Type': 'Weekly ',
					'Start Time': '09:15:00',
					Days: 'Monday, Wednesday'
				}
			])
		);
		expect(jobs[0]?.cronExpr).toBe('15 9 * * 1,3');
	});
});

describe('scheduleToCron', () => {
	it('returns null when start time is missing', () => {
		expect(scheduleToCron({ scheduleType: 'Daily', startTime: 'N/A' })).toBeNull();
	});
	it('maps monthly day-of-month', () => {
		expect(scheduleToCron({ scheduleType: 'Monthly', startTime: '02:05:00', days: '1, 15' })).toBe(
			'5 2 1,15 * *'
		);
	});
});
