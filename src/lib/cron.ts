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

function partsInTimeZone(date: Date, timeZone: string): TzParts {
	const fmt = new Intl.DateTimeFormat('en-US', {
		timeZone,
		weekday: 'short',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		hour12: false
	});
	const out: Record<string, string> = {};
	for (const p of fmt.formatToParts(date)) out[p.type] = p.value;
	let hour = Number(out['hour']);
	if (hour === 24) hour = 0;
	return {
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

export function cronMatches(expr: string, date: Date, timeZone = 'UTC'): boolean {
	const parsed = parseCron(expr);
	if (!parsed) return false;
	try {
		return matchesParts(parsed, partsInTimeZone(date, timeZone));
	} catch {
		return false;
	}
}

/** Next `count` run instants strictly after `from`, scanning minute by minute (≤370 days ahead). */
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
	const results: string[] = [];
	const cursor = new Date(from);
	cursor.setUTCSeconds(0, 0);
	cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
	const limit = 370 * 24 * 60;
	for (let i = 0; i < limit && results.length < count; i++) {
		if (matchesParts(parsed, partsInTimeZone(cursor, validTz))) {
			results.push(cursor.toISOString());
		}
		cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
	}
	return results;
}

export function nextRun(expr: string, timeZone = 'UTC', from: Date = new Date()): string | null {
	return nextRuns(expr, timeZone, from, 1)[0] ?? null;
}
