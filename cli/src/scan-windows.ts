import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { commandFingerprint, type SyncJobInput } from './client.js';

const execFileAsync = promisify(execFile);

import {
	localTimeZone,
	mergeScannedJobs,
	nextRunAfterLast,
	type ScannedJob
} from './scan-shared.js';

// Re-exported for existing importers; definitions live in scan-shared.ts so
// the POSIX crontab parser can use them without the schtasks graph.
export { localTimeZone, mergeScannedJobs } from './scan-shared.js';
export type { ScannedJob } from './scan-shared.js';

/** Small RFC-4180-style CSV parser: quoted fields, "" escapes, CRLF, embedded newlines. */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let inQuotes = false;
	let i = 0;
	const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	while (i < src.length) {
		const ch = src[i];
		if (inQuotes) {
			if (ch === '"') {
				if (src[i + 1] === '"') {
					field += '"';
					i += 2;
				} else {
					inQuotes = false;
					i += 1;
				}
			} else {
				field += ch;
				i += 1;
			}
		} else if (ch === '"') {
			inQuotes = true;
			i += 1;
		} else if (ch === ',') {
			row.push(field);
			field = '';
			i += 1;
		} else if (ch === '\r') {
			i += src[i + 1] === '\n' ? 2 : 1;
			row.push(field);
			field = '';
			rows.push(row);
			row = [];
		} else if (ch === '\n') {
			row.push(field);
			field = '';
			rows.push(row);
			row = [];
			i += 1;
		} else {
			field += ch;
			i += 1;
		}
	}
	if (field.length > 0 || row.length > 0 || inQuotes) {
		row.push(field);
		rows.push(row);
	}
	return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

/**
 * Parse a schtasks date such as "19/12/2026 00:00:00", "12/19/2026 12:00 AM",
 * "2026-12-19 00:00:00". Returns ISO string or null.
 * Ambiguous slash dates use locale day-first unless en-US (month-first).
 */
export function parseSchtasksDate(value: string): string | null {
	const v = value.trim();
	if (!v || /^n\/a$/i.test(v) || /not available/i.test(v)) return null;

	const iso = Date.parse(v);
	// Date.parse handles ISO reliably; for slash dates it is locale-dependent, so handle below.
	if (/^\d{4}-\d{2}-\d{2}/.test(v) && !Number.isNaN(iso)) return new Date(iso).toISOString();

	const m = v.match(
		/^(?<first>\d{1,2})\/(?<second>\d{1,2})\/(?<year>\d{2,4})(?:[ T]+(?<hour>\d{1,2}):(?<minute>\d{2})(?::(?<seconds>\d{2}))?\s*(?<ampm>AM|PM)?)?$/i
	);
	if (m) {
		const groups: Record<string, string | undefined> = m.groups ?? {};
		const a = Number(groups.first);
		const b = Number(groups.second);
		const yearRaw = Number(groups.year);
		const year = yearRaw < 100 ? 2000 + yearRaw : yearRaw;
		let day: number;
		let month: number;
		if (a > 12 && b <= 12) {
			day = a;
			month = b;
		} else if (b > 12 && a <= 12) {
			month = a;
			day = b;
		} else {
			const locale = Intl.DateTimeFormat().resolvedOptions().locale;
			if (/^en[-_]US/i.test(locale)) {
				month = a;
				day = b;
			} else {
				day = a;
				month = b;
			}
		}
		let hour = groups.hour !== undefined ? Number(groups.hour) : 0;
		const minute = groups.minute !== undefined ? Number(groups.minute) : 0;
		const second = groups.seconds !== undefined ? Number(groups.seconds) : 0;
		const ampm = groups.ampm?.toUpperCase();
		if (ampm === 'PM' && hour < 12) hour += 12;
		if (ampm === 'AM' && hour === 12) hour = 0;
		const d = new Date(year, month - 1, day, hour, minute, second);
		return Number.isNaN(d.getTime()) ? null : d.toISOString();
	}
	// Fallback: let Date.parse try (e.g. "19 Dec 2026 00:00:00")
	if (!Number.isNaN(iso)) return new Date(iso).toISOString();
	return null;
}

const DAY_NAMES: Record<string, number> = {
	sunday: 0,
	sun: 0,
	monday: 1,
	mon: 1,
	tuesday: 2,
	tue: 2,
	tues: 2,
	wednesday: 3,
	wed: 3,
	thursday: 4,
	thu: 4,
	thur: 4,
	thurs: 4,
	friday: 5,
	fri: 5,
	saturday: 6,
	sat: 6
};

function parseStartMinutes(startTime: string): { minute: number; hour: number } | null {
	const m = startTime
		.trim()
		.match(/^(?<hour>\d{1,2}):(?<minute>\d{2})(?::(?<seconds>\d{2}))?\s*(?<ampm>AM|PM)?$/i);
	if (!m) return null;
	const groups: Record<string, string | undefined> = m.groups ?? {};
	let hour = Number(groups.hour);
	const minute = Number(groups.minute);
	const ampm = groups.ampm?.toUpperCase();
	const ap = startTime.slice(-2).toUpperCase();
	const meridiem = ampm ?? (ap === 'AM' || ap === 'PM' ? ap : undefined);
	if (meridiem === 'PM' && hour < 12) hour += 12;
	if (meridiem === 'AM' && hour === 12) hour = 0;
	if (hour > 23 || minute > 59) return null;
	return { minute, hour };
}

export interface ScheduleFields {
	scheduleType: string;
	schedule?: string;
	startTime?: string;
	days?: string;
	months?: string;
	/** Windows "Repeat: Every" cell, e.g. "0 Hour(s), 30 Minute(s)". */
	repeatEvery?: string;
}

/** Parse Windows Repeat: Every ("H Hour(s), M Minute(s)") into total minutes. */
export function repeatEveryToMinutes(value: string | undefined): number | null {
	if (!value) return null;
	const trimmed = value.trim();
	if (!trimmed || /^disabled$/i.test(trimmed) || /^none$/i.test(trimmed)) return null;
	const hours = trimmed.match(/(\d+)\s*hour/i);
	const minutes = trimmed.match(/(\d+)\s*minute/i);
	if (!hours && !minutes) return null;
	const total = (hours ? Number(hours[1]) * 60 : 0) + (minutes ? Number(minutes[1]) : 0);
	return total > 0 ? total : null;
}

/**
 * Convert a Windows repeating-minute trigger (start time + Repeat: Every N
 * minutes) to an honest 5-field cron expression. Handles intervals that fit
 * within an hour (including non-zero start offsets, e.g. 00:55 every 30 min
 * -> 25,55 * * * *) and whole-hour multiples that divide a day.
 */
function repeatingMinutesToCron(
	totalMinutes: number,
	start: { hour: number; minute: number }
): string | null {
	if (totalMinutes < 60) {
		if (60 % totalMinutes !== 0) return null;
		const minuteOffset = start.minute % totalMinutes;
		const minuteField =
			totalMinutes === 1
				? '*'
				: minuteOffset === 0
					? `*/${totalMinutes}`
					: Array.from(
							{ length: 60 / totalMinutes },
							(_, i) => minuteOffset + i * totalMinutes
						).join(',');
		if (!minuteField) return null;
		return `${minuteField} * * * *`;
	}
	if (totalMinutes % 60 !== 0) return null;
	const stepHours = totalMinutes / 60;
	if (stepHours === 1) return `${start.minute} * * * *`;
	if (stepHours >= 24 || 24 % stepHours !== 0) return null;
	const hourField =
		start.hour % stepHours === 0
			? `*/${stepHours}`
			: Array.from({ length: 24 / stepHours }, (_, i) => start.hour + i * stepHours)
					.filter((h) => h < 24)
					.sort((a, b) => a - b)
					.join(',');
	return `${start.minute} ${hourField} * * *`;
}

/** Best-effort Schedule Type -> cron. Returns null when not safely mappable. */
export function scheduleToCron(fields: ScheduleFields): string | null {
	const type = fields.scheduleType.trim().toLowerCase();
	const start = fields.startTime ? parseStartMinutes(fields.startTime) : null;
	if (!start) return null;
	const time = `${start.minute} ${start.hour}`;

	if (type.startsWith('one time only') && type.includes('minute')) {
		const repeatMinutes = repeatEveryToMinutes(fields.repeatEvery);
		if (repeatMinutes === null) return null;
		return repeatingMinutesToCron(repeatMinutes, start);
	}
	if (type.startsWith('daily')) {
		const days = (fields.days ?? '').trim();
		const every = days.match(/every\s+(\d+)\s+day/i);
		if (every && Number(every[1]) > 1) return null;
		return `${time} * * *`;
	}
	if (type.startsWith('weekly')) {
		const raw = (fields.days ?? '').toLowerCase();
		const found = new Set<number>();
		for (const [name, num] of Object.entries(DAY_NAMES)) {
			const re = new RegExp(`\\b${name}\\b`);
			if (re.test(raw)) found.add(num);
		}
		if (found.size === 0) return null;
		const dow = [...found].sort((a, b) => a - b).join(',');
		return `${time} * * ${dow}`;
	}
	if (type.startsWith('monthly')) {
		const raw = (fields.days ?? '').trim();
		if (/every\s+1\s+day/i.test(raw) || /^1$/i.test(raw)) return `${time} 1 * *`;
		const nums = raw
			.split(/[,\s]+/)
			.map((s) => s.trim())
			.filter((s) => /^\d{1,2}$/.test(s))
			.map((s) => Number(s))
			.filter((n) => n >= 1 && n <= 31);
		if (nums.length === 0) return null;
		return `${time} ${[...new Set(nums)].sort((a, b) => a - b).join(',')} * *`;
	}
	return null;
}

function lastStatusFrom(lastResult: string, status: string): string | null {
	if (/running/i.test(status)) return 'running';
	const v = lastResult.trim();
	if (!v || /^n\/a$/i.test(v)) return null;
	if (v === '0') return 'ok';
	// 267011 = 0x41301 "task has not yet run"
	if (v === '267011' || v === '267008' || v === '267009') return null;
	return 'failed';
}

/**
 * Opt-in marker: only tasks under the \Quartu\ folder are imported.
 * Create/annotate a task there (manually in Task Scheduler or via
 * `quartu install`) to make it a Quartu job — everything else on the
 * machine is ignored by default.
 */
export function isQuartuTaskId(nativeId: string): boolean {
	return /^\\quartu\\/i.test(nativeId.trim());
}

/** @deprecated alias kept for compatibility */
export const isQuartuWrapperTaskId = isQuartuTaskId;

export function parseSchtasksCsv(csv: string): ScannedJob[] {
	const rows = parseCsv(csv);
	if (rows.length < 2) return [];
	const header = rows[0].map((h) => h.trim().toLowerCase());
	const idx = (name: string): number => header.indexOf(name.toLowerCase());
	const get = (row: string[], name: string): string => {
		const i = idx(name);
		return i >= 0 ? (row[i] ?? '').trim() : '';
	};

	const jobs: ScannedJob[] = [];
	for (const row of rows.slice(1)) {
		const nativeId = get(row, 'TaskName');
		if (!nativeId) continue;
		// schtasks repeats the header row before each folder group in /v output.
		if (/^taskname$/i.test(nativeId.trim())) continue;
		// Opt-in only: import tasks under \Quartu\ (manually created there or
		// installed by `quartu install`). All other tasks are ignored.
		if (!isQuartuTaskId(nativeId)) continue;
		const status = get(row, 'Status');
		const scheduledState = get(row, 'Scheduled Task State');
		const enabled = !/disabled/i.test(status) && !/disabled/i.test(scheduledState);
		const scheduleType = get(row, 'Schedule Type');
		const schedule = get(row, 'Schedule');
		const repeatEvery = get(row, 'Repeat: Every');
		const scheduleDetail = /scheduling data is not available/i.test(schedule) ? '' : schedule;
		const repeatDetail = repeatEvery && !/^n\/a$/i.test(repeatEvery) ? `every ${repeatEvery}` : '';
		const nativeSchedule = scheduleDetail
			? `${scheduleType}: ${scheduleDetail}`.trim()
			: repeatDetail
				? `${scheduleType} (${repeatDetail})`.trim()
				: scheduleType;
		const cronExpr = scheduleToCron({
			scheduleType,
			schedule,
			startTime: get(row, 'Start Time'),
			days: get(row, 'Days'),
			months: get(row, 'Months'),
			repeatEvery
		});
		const name = nativeId.split(/[\\/]/).filter(Boolean).pop() ?? nativeId;
		const lastResult = get(row, 'Last Result');
		const lastRunAt = parseSchtasksDate(get(row, 'Last Run Time'));
		const nextRunAt = nextRunAfterLast(parseSchtasksDate(get(row, 'Next Run Time')), lastRunAt);
		jobs.push({
			nativeId,
			name,
			cronExpr,
			timezone: localTimeZone(),
			command: get(row, 'Task To Run'),
			enabled,
			source: 'imported',
			target: 'local',
			nextRunAt,
			lastStatus: lastStatusFrom(lastResult, status),
			nativeSchedule,
			scheduleType,
			lastRunAt,
			lastResult: lastResult || null,
			status
		});
	}
	return mergeScannedJobs(jobs);
}

export async function scanWindowsTasks(): Promise<ScannedJob[]> {
	if (process.platform !== 'win32') {
		throw new Error('Task Scheduler scan is only available on Windows.');
	}
	const { stdout } = await execFileAsync('schtasks', ['/query', '/fo', 'CSV', '/v'], {
		encoding: 'utf8',
		maxBuffer: 32 * 1024 * 1024,
		timeout: 60_000,
		windowsHide: true
	});
	return parseSchtasksCsv(stdout);
}

/** Metadata-only wire job: fingerprint replaces the plaintext command. */
export function toSyncJob(job: ScannedJob): SyncJobInput {
	return {
		nativeId: job.nativeId,
		name: job.name,
		cronExpr: job.cronExpr,
		timezone: job.timezone,
		commandFingerprint: commandFingerprint(job.command),
		enabled: job.enabled,
		source: 'imported',
		target: 'local',
		nextRunAt: job.nextRunAt,
		lastStatus: job.lastStatus,
		nativeSchedule: job.nativeSchedule,
		jitterSeconds: job.jitterSeconds ?? 0
	};
}
