import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { commandFingerprint, type SyncJobInput } from './client.js';

const execFileAsync = promisify(execFile);

/**
 * Local-only scan result. Carries the plaintext `command` because local
 * execution (`quartu run`) needs it — it must never be put on the wire;
 * use {@link toSyncJob} for the metadata-only upload shape.
 */
export interface ScannedJob {
	nativeId: string;
	name: string;
	cronExpr: string | null;
	timezone: string;
	command: string;
	enabled: boolean;
	source: 'imported';
	target: 'local';
	nextRunAt: string | null;
	lastStatus: string | null;
	nativeSchedule: string;
	scheduleType: string;
	lastRunAt: string | null;
	lastResult: string | null;
	status: string;
}

/** Small RFC-4180-style CSV parser: quoted fields, "" escapes, CRLF, embedded newlines. */
export function parseCsv(text: string): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let inQuotes = false;
	let i = 0;
	const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	while (i < src.length) {
		const ch = src[i] as string;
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

export function localTimeZone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
	} catch {
		return 'UTC';
	}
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
		/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i
	);
	if (m) {
		const a = Number(m[1]);
		const b = Number(m[2]);
		const yearRaw = Number(m[3]);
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
			const locale = Intl.DateTimeFormat().resolvedOptions().locale ?? '';
			if (/^en[-_]US/i.test(locale)) {
				month = a;
				day = b;
			} else {
				day = a;
				month = b;
			}
		}
		let hour = m[4] !== undefined ? Number(m[4]) : 0;
		const minute = m[5] !== undefined ? Number(m[5]) : 0;
		const second = m[6] !== undefined ? Number(m[6]) : 0;
		const ampm = m[7]?.toUpperCase();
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
	const m = startTime.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
	if (!m) return null;
	let hour = Number(m[1]);
	const minute = Number(m[2]);
	const ampm = m[3 + 1]?.toUpperCase(); // m[4]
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
}

/** Best-effort Schedule Type -> cron. Returns null when not safely mappable. */
export function scheduleToCron(fields: ScheduleFields): string | null {
	const type = fields.scheduleType.trim().toLowerCase();
	const start = fields.startTime ? parseStartMinutes(fields.startTime) : null;
	if (!start) return null;
	const time = `${start.minute} ${start.hour}`;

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
	const header = (rows[0] as string[]).map((h) => h.trim().toLowerCase());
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
		const nativeSchedule = schedule ? `${scheduleType}: ${schedule}`.trim() : scheduleType;
		const cronExpr = scheduleToCron({
			scheduleType,
			schedule,
			startTime: get(row, 'Start Time'),
			days: get(row, 'Days'),
			months: get(row, 'Months')
		});
		const name = nativeId.split(/[\\/]/).filter(Boolean).pop() ?? nativeId;
		const lastResult = get(row, 'Last Result');
		jobs.push({
			nativeId,
			name,
			cronExpr,
			timezone: localTimeZone(),
			command: get(row, 'Task To Run'),
			enabled,
			source: 'imported',
			target: 'local',
			nextRunAt: parseSchtasksDate(get(row, 'Next Run Time')),
			lastStatus: lastStatusFrom(lastResult, status),
			nativeSchedule,
			scheduleType,
			lastRunAt: parseSchtasksDate(get(row, 'Last Run Time')),
			lastResult: lastResult || null,
			status
		});
	}
	return mergeScannedJobs(jobs);
}

/**
 * schtasks /v emits one row per trigger, so a multi-trigger task appears
 * several times with the same TaskName. Merge those rows into one job:
 * cron is kept only when every trigger maps to the same expression,
 * otherwise cronExpr is null and all native schedules are preserved.
 */
export function mergeScannedJobs(jobs: ScannedJob[]): ScannedJob[] {
	const groups = new Map<string, ScannedJob[]>();
	for (const job of jobs) {
		const group = groups.get(job.nativeId);
		if (group) group.push(job);
		else groups.set(job.nativeId, [job]);
	}
	const merged: ScannedJob[] = [];
	for (const group of groups.values()) {
		const first = group[0] as ScannedJob;
		if (group.length === 1) {
			merged.push(first);
			continue;
		}
		let base = first;
		for (const job of group) {
			if (job.lastRunAt && (!base.lastRunAt || job.lastRunAt > base.lastRunAt)) base = job;
		}
		const sameCron = group.every((job) => job.cronExpr === first.cronExpr);
		const nextRuns = group.map((j) => j.nextRunAt).filter((v): v is string => v !== null).sort();
		const lastRuns = group.map((j) => j.lastRunAt).filter((v): v is string => v !== null).sort();
		merged.push({
			...base,
			cronExpr: sameCron ? first.cronExpr : null,
			nativeSchedule: [...new Set(group.map((j) => j.nativeSchedule))].join(' | '),
			scheduleType: [...new Set(group.map((j) => j.scheduleType))].join(' | '),
			nextRunAt: nextRuns[0] ?? null,
			lastRunAt: lastRuns[lastRuns.length - 1] ?? null
		});
	}
	return merged;
}

export async function scanWindowsTasks(): Promise<ScannedJob[]> {
	if (process.platform !== 'win32') {
		throw new Error('Task Scheduler scan is only available on Windows.');
	}
	const { stdout } = await execFileAsync('schtasks', ['/query', '/fo', 'CSV', '/v'], {
		encoding: 'utf8',
		maxBuffer: 32 * 1024 * 1024,
		timeout: 60_000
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
		nativeSchedule: job.nativeSchedule
	};
}
