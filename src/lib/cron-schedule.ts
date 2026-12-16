import { parseCron } from './cron-parse.ts';
import type { CronParts } from './cron-parse.ts';

/**
 * Schedule matching/previews over parsed cron expressions (see
 * ./cron-parse.ts for the dialect and parser). Used by the web UI
 * (next-run previews) and the cron Worker (due-job matching); the CLI
 * intentionally imports only the parser, keeping matcher code — and the
 * timezone formatter cache — out of the CLI bundle.
 */
interface TzParts {
	year: number;
	minute: number;
	hour: number;
	dayOfMonth: number;
	month: number;
	dayOfWeek: number;
}

const WEEKDAYS: Record<string, number> = {
	Sun: 0,
	Mon: 1,
	Tue: 2,
	Wed: 3,
	Thu: 4,
	Fri: 5,
	Sat: 6
};

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
	let fmt = formatterCache.get(timeZone);
	if (!fmt) {
		fmt = new Intl.DateTimeFormat('en-US', {
			timeZone,
			weekday: 'short',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			hour12: false
		});
		formatterCache.set(timeZone, fmt);
	}
	return fmt;
}

function partsInTimeZone(date: Date, timeZone: string): TzParts {
	const fmt = formatterFor(timeZone);
	const out: Record<string, string> = {};
	for (const p of fmt.formatToParts(date)) out[p.type] = p.value;
	let hour = Number(out['hour']);
	if (hour === 24) hour = 0;
	return {
		year: Number(out['year']),
		minute: Number(out['minute']),
		hour,
		dayOfMonth: Number(out['day']),
		month: Number(out['month']),
		dayOfWeek: WEEKDAYS[out['weekday'] ?? 'Sun'] ?? 0
	};
}

function daysInMonth(year: number, month: number): number {
	return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function dowOfDay(year: number, month: number, day: number): number {
	return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Nearest Mon–Fri day to `nominal` in the month (clamped to month-end first). */
function nearestWeekdayDay(year: number, month: number, nominal: number): number {
	const dim = daysInMonth(year, month);
	let day = Math.min(nominal, dim);
	const dow = dowOfDay(year, month, day);
	if (dow === 6) day = day === 1 ? 3 : day - 1; // Saturday: Fri before, or Mon 3rd for the 1st
	if (dow === 0) day = day === dim ? day - 2 : day + 1; // Sunday: Mon after, or Fri before at month-end
	return day;
}

function domMatches(parts: CronParts, year: number, month: number, dom: number): boolean {
	if (parts.dayOfMonth.has(dom)) return true;
	if (parts.domLast && dom === daysInMonth(year, month)) return true;
	for (const nominal of parts.domNearestWeekday) {
		if (nearestWeekdayDay(year, month, nominal) === dom) return true;
	}
	return false;
}

function dowMatches(
	parts: CronParts,
	year: number,
	month: number,
	dom: number,
	dow: number
): boolean {
	if (parts.dayOfWeek.has(dow)) return true;
	if (parts.dowLast.has(dow) && dom > daysInMonth(year, month) - 7) return true;
	return parts.dowNth.some((e) => e.weekday === dow && Math.ceil(dom / 7) === e.nth);
}

function dayMatches(
	parts: CronParts,
	year: number,
	month: number,
	dom: number,
	dow: number
): boolean {
	const domOk = domMatches(parts, year, month, dom);
	const dowOk = dowMatches(parts, year, month, dom, dow);
	if (parts.domRestricted && parts.dowRestricted) return domOk || dowOk;
	return domOk && dowOk;
}

function matchesParts(parts: CronParts, p: TzParts): boolean {
	if (!parts.minute.has(p.minute) || !parts.hour.has(p.hour) || !parts.month.has(p.month)) {
		return false;
	}
	return dayMatches(parts, p.year, p.month, p.dayOfMonth, p.dayOfWeek);
}

/** True when both instants fall in the same wall-clock minute in `timeZone` (DST fall-back repeats). */
export function sameWallMinute(a: Date, b: Date, timeZone = 'UTC'): boolean {
	try {
		const pa = partsInTimeZone(a, timeZone);
		const pb = partsInTimeZone(b, timeZone);
		return (
			pa.year === pb.year &&
			pa.month === pb.month &&
			pa.dayOfMonth === pb.dayOfMonth &&
			pa.hour === pb.hour &&
			pa.minute === pb.minute
		);
	} catch {
		return false;
	}
}

export function cronMatches(expr: string, date: Date, timeZone = 'UTC'): boolean {
	const parsed = parseCron(expr);
	if (!parsed) return false;
	try {
		return matchesParts(parsed, partsInTimeZone(date, timeZone));
	} catch {
		return false;
	}
}

/** Convert a wall-clock time in `timeZone` to a UTC instant (offset iterated twice). */
function zonedTimeToUtc(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	timeZone: string
): Date {
	const desired = Date.UTC(year, month - 1, day, hour, minute);
	let guess = desired;
	for (let i = 0; i < 2; i++) {
		const p = partsInTimeZone(new Date(guess), timeZone);
		const asUtc = Date.UTC(p.year, p.month - 1, p.dayOfMonth, p.hour, p.minute);
		guess += desired - asUtc;
	}
	return new Date(guess);
}

/**
 * Next `count` run instants strictly after `from` (≤370 days ahead).
 * Iterates calendar days in the target timezone × matching hour/minute
 * combos — O(days), not O(minutes) — so rare schedules stay cheap on Workers.
 * Ambiguous DST fall-back times resolve to a single instant.
 */
export function nextRuns(
	expr: string,
	timeZone = 'UTC',
	from: Date = new Date(),
	count = 5
): string[] {
	const parsed = parseCron(expr);
	if (!parsed) return [];
	let validTz = timeZone;
	try {
		partsInTimeZone(from, validTz);
	} catch {
		validTz = 'UTC';
	}
	const start = partsInTimeZone(from, validTz);
	const hours = [...parsed.hour].sort((a, b) => a - b);
	const minutes = [...parsed.minute].sort((a, b) => a - b);
	const results: string[] = [];
	// Calendar-day cursor in the target timezone, advanced via UTC date math on Y/M/D.
	let dayCursor = Date.UTC(start.year, start.month - 1, start.dayOfMonth);
	for (let d = 0; d < 370 && results.length < count; d++) {
		const date = new Date(dayCursor);
		const y = date.getUTCFullYear();
		const m = date.getUTCMonth() + 1;
		const dom = date.getUTCDate();
		const dow = date.getUTCDay();
		dayCursor += 24 * 60 * 60 * 1000;
		if (!parsed.month.has(m)) continue;
		if (!dayMatches(parsed, y, m, dom, dow)) continue;
		const dayInstants: number[] = [];
		for (const h of hours) {
			for (const mi of minutes) {
				const instant = zonedTimeToUtc(y, m, dom, h, mi, validTz);
				if (instant.getTime() > from.getTime()) dayInstants.push(instant.getTime());
			}
		}
		dayInstants.sort((a, b) => a - b);
		for (const t of dayInstants) {
			if (results.length >= count) break;
			results.push(new Date(t).toISOString());
		}
	}
	return results;
}

export function nextRun(expr: string, timeZone = 'UTC', from: Date = new Date()): string | null {
	return nextRuns(expr, timeZone, from, 1)[0] ?? null;
}
