/**
 * Minimal 5-field cron support (minute hour day-of-month month day-of-week)
 * for HTTP/cloud jobs. Supports wildcard, step, value, range, range/step and comma lists.
 * Day-of-month/day-of-week use OR semantics when both are restricted
 * (standard Vixie cron behaviour).
 */

export interface CronParts {
	minute: Set<number>;
	hour: Set<number>;
	dayOfMonth: Set<number>;
	month: Set<number>;
	dayOfWeek: Set<number>; // 0 = Sunday
	domRestricted: boolean;
	dowRestricted: boolean;
}

const FIELD_RANGES: Array<[number, number]> = [
	[0, 59],
	[0, 23],
	[1, 31],
	[1, 12],
	[0, 7]
];

function parseField(field: string, min: number, max: number): Set<number> | null {
	const values = new Set<number>();
	for (const part of field.split(',')) {
		if (!part) return null;
		const [range, stepRaw] = part.split('/');
		const step = stepRaw === undefined ? 1 : Number(stepRaw);
		if (!Number.isInteger(step) || step < 1) return null;
		let lo: number;
		let hi: number;
		if (range === '*') {
			lo = min;
			hi = max;
		} else if (/^\d+$/.test(range)) {
			lo = hi = Number(range);
			if (stepRaw !== undefined) hi = max; // "N/step" means N..max
		} else {
			const m = range.match(/^(\d+)-(\d+)$/);
			if (!m) return null;
			lo = Number(m[1]);
			hi = Number(m[2]);
		}
		if (lo < min || hi > max || lo > hi) return null;
		for (let v = lo; v <= hi; v += step) values.add(v);
	}
	return values.size > 0 ? values : null;
}

export function parseCron(expr: string): CronParts | null {
	const fields = expr.trim().split(/\s+/);
	if (fields.length !== 5) return null;
	const sets: Array<Set<number> | null> = fields.map((f, i) => {
		const [min, max] = FIELD_RANGES[i] as [number, number];
		return parseField(f, min, max);
	});
	if (sets.some((s) => s === null)) return null;
	const dow = sets[4] as Set<number>;
	if (dow.has(7)) {
		dow.delete(7);
		dow.add(0);
	}
	return {
		minute: sets[0] as Set<number>,
		hour: sets[1] as Set<number>,
		dayOfMonth: sets[2] as Set<number>,
		month: sets[3] as Set<number>,
		dayOfWeek: dow,
		domRestricted: fields[2] !== '*',
		dowRestricted: fields[4] !== '*'
	};
}

export function isValidCron(expr: string): boolean {
	return parseCron(expr) !== null;
}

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

function matchesParts(parts: CronParts, p: TzParts): boolean {
	if (!parts.minute.has(p.minute) || !parts.hour.has(p.hour) || !parts.month.has(p.month)) {
		return false;
	}
	const domOk = parts.dayOfMonth.has(p.dayOfMonth);
	const dowOk = parts.dayOfWeek.has(p.dayOfWeek);
	if (parts.domRestricted && parts.dowRestricted) return domOk || dowOk;
	return domOk && dowOk;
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
		const domOk = parsed.dayOfMonth.has(dom);
		const dowOk = parsed.dayOfWeek.has(dow);
		const dayMatches =
			parsed.domRestricted && parsed.dowRestricted ? domOk || dowOk : domOk && dowOk;
		if (!dayMatches) continue;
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
