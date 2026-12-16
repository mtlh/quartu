/**
 * Extended 5-field cron support (minute hour day-of-month month day-of-week)
 * for HTTP/cloud jobs: parsing, validation and normalisation. Matching and
 * next-run previews live in ./cron-schedule.ts. This is the sole parser:
 * the CLI (cli/src/cron.ts) imports it directly, so validation can never
 * drift between front doors.
 *
 * Supported dialect:
 * - wildcard `*`, steps (`*\/5`, `1-30\/2`, `5/15` meaning 5..max), values,
 *   ranges, comma lists.
 * - JAN–DEC month names and SUN–SAT weekday names anywhere a number is
 *   allowed in the month / day-of-week fields (values, ranges, lists, steps;
 *   mixed name/number ranges allowed). Three letters, case-insensitive.
 *   Day-of-week 0 and 7 are both Sunday.
 * - Aliases as the whole expression: @yearly/@annually, @monthly, @weekly,
 *   @daily/@midnight, @hourly.
 * - `?` as the whole day-of-month / day-of-week field: wildcard, i.e.
 *   unrestricted (like `*`) for the dom/dow OR rule below.
 * - Day-of-month specials, as the whole field only: `L` (last day of month)
 *   and `<day>W` (nearest weekday, Mon–Fri, to that day within the month;
 *   a day past month-end clamps to the last day first).
 * - Day-of-week specials, as the whole field only: `<weekday>L` (last such
 *   weekday of the month, e.g. `5L`, `FRIL`) and `<weekday>#<n>` (n-th such
 *   weekday, n = 1–5, e.g. `5#3`; months without an n-th occurrence skip).
 * - Day-of-month/day-of-week use OR semantics when both are restricted
 *   (standard Vixie cron behaviour); `*` and `?` are unrestricted, every
 *   other form (incl. L/W/# specials) is restricted.
 *
 * Deliberately NOT supported (rejected by validation, never silently
 * reinterpreted): 6/7-field forms with seconds and/or a year field —
 * execution granularity here is 1 minute (cron Worker trigger, native
 * schedulers), so second-level schedules cannot be honoured honestly — as
 * well as `L` offsets (`L-3`), `LW`, week fields, `@reboot`, and combining
 * L/W/# forms into lists/ranges/steps.
 */

export interface CronParts {
	minute: Set<number>;
	hour: Set<number>;
	dayOfMonth: Set<number>;
	month: Set<number>;
	dayOfWeek: Set<number>; // 0 = Sunday
	domRestricted: boolean;
	dowRestricted: boolean;
	/** Day-of-month field was `L` (last day of month). */
	domLast: boolean;
	/** Nominal days from day-of-month `<day>W` forms (nearest weekday). */
	domNearestWeekday: Set<number>;
	/** Weekdays from day-of-week `<weekday>L` forms (last such weekday). */
	dowLast: Set<number>;
	/** Day-of-week `<weekday>#<n>` forms. */
	dowNth: Array<{ weekday: number; nth: number }>;
}

const FIELD_RANGES: Array<[number, number]> = [
	[0, 59],
	[0, 23],
	[1, 31],
	[1, 12],
	[0, 7]
];

const FIELD_LABELS = ['minute', 'hour', 'day-of-month', 'month', 'day-of-week'] as const;

/** Whole-expression aliases; keys are lowercase. */
export const CRON_ALIASES: Record<string, string> = {
	'@yearly': '0 0 1 1 *',
	'@annually': '0 0 1 1 *',
	'@monthly': '0 0 1 * *',
	'@weekly': '0 0 * * 0',
	'@daily': '0 0 * * *',
	'@midnight': '0 0 * * *',
	'@hourly': '0 * * * *'
};

const MONTH_NAME_VALUES: Record<string, number> = {
	JAN: 1,
	FEB: 2,
	MAR: 3,
	APR: 4,
	MAY: 5,
	JUN: 6,
	JUL: 7,
	AUG: 8,
	SEP: 9,
	OCT: 10,
	NOV: 11,
	DEC: 12
};

const DOW_NAME_VALUES: Record<string, number> = {
	SUN: 0,
	MON: 1,
	TUE: 2,
	WED: 3,
	THU: 4,
	FRI: 5,
	SAT: 6
};

type ParsedField =
	| {
			values: Set<number>;
			restricted: boolean;
			domLast?: boolean;
			domNearestWeekday?: Set<number>;
			dowLast?: Set<number>;
			dowNth?: Array<{ weekday: number; nth: number }>;
	  }
	| { error: string };

function resolveToken(token: string, fieldIndex: number): { value: number } | { error: string } {
	if (/^\d+$/.test(token)) return { value: Number(token) };
	const upper = token.toUpperCase();
	if (fieldIndex === 3 && upper in MONTH_NAME_VALUES) {
		return { value: MONTH_NAME_VALUES[upper] as number };
	}
	if (fieldIndex === 4 && upper in DOW_NAME_VALUES) {
		return { value: DOW_NAME_VALUES[upper] as number };
	}
	if (/^[A-Za-z]+$/.test(token)) {
		if (fieldIndex === 3 || fieldIndex === 4) {
			return {
				error:
					fieldIndex === 3
						? `unknown month name "${token}" (use JAN–DEC or 1–12)`
						: `unknown weekday name "${token}" (use SUN–SAT or 0–7)`
			};
		}
		return {
			error: `names are only allowed in the month (JAN–DEC) and day-of-week (SUN–SAT) fields`
		};
	}
	return { error: `malformed value "${token}"` };
}

function parseNormalField(
	field: string,
	fieldIndex: number,
	min: number,
	max: number
): ParsedField {
	const label = FIELD_LABELS[fieldIndex];
	const values = new Set<number>();
	for (const part of field.split(',')) {
		if (!part) return { error: `${label} field "${field}": empty list element` };
		const stepParts = part.split('/');
		if (stepParts.length > 2) {
			return { error: `${label} field "${field}": malformed step in "${part}"` };
		}
		const [range, stepRaw] = stepParts as [string, string | undefined];
		const step = stepRaw === undefined ? 1 : Number(stepRaw);
		if (!Number.isInteger(step) || step < 1) {
			return { error: `${label} field "${field}": step must be a positive integer in "${part}"` };
		}
		let lo: number;
		let hi: number;
		if (range === '*') {
			lo = min;
			hi = max;
		} else if (range.includes('-')) {
			const bounds = range.split('-');
			if (bounds.length !== 2 || !bounds[0] || !bounds[1]) {
				return { error: `${label} field "${field}": malformed range "${part}"` };
			}
			const loRes = resolveToken(bounds[0], fieldIndex);
			if ('error' in loRes) return { error: `${label} field "${field}": ${loRes.error}` };
			const hiRes = resolveToken(bounds[1], fieldIndex);
			if ('error' in hiRes) return { error: `${label} field "${field}": ${hiRes.error}` };
			lo = loRes.value;
			hi = hiRes.value;
		} else {
			const res = resolveToken(range, fieldIndex);
			if ('error' in res) return { error: `${label} field "${field}": ${res.error}` };
			lo = res.value;
			hi = stepRaw !== undefined ? max : res.value; // "N/step" means N..max
		}
		if (lo < min || hi > max || lo > hi) {
			return {
				error: `${label} field "${field}": value out of range (${min}–${max}) in "${part}"`
			};
		}
		for (let v = lo; v <= hi; v += step) values.add(v);
	}
	if (values.size === 0) return { error: `${label} field "${field}": no values` };
	return { values, restricted: true };
}

function fullRangeSet(min: number, max: number): Set<number> {
	const values = new Set<number>();
	for (let v = min; v <= max; v++) values.add(v);
	return values;
}

function parseFieldFull(field: string, fieldIndex: number): ParsedField {
	const [min, max] = FIELD_RANGES[fieldIndex] as [number, number];
	const label = FIELD_LABELS[fieldIndex];

	if (fieldIndex === 2 || fieldIndex === 4) {
		if (field === '?') return { values: fullRangeSet(min, max), restricted: false };
		if (field.includes('?')) {
			return {
				error: `${label} field "${field}": "?" must be the whole field (it means unrestricted, like "*")`
			};
		}
	}

	if (fieldIndex === 2) {
		if (/^L$/i.test(field)) {
			return { values: new Set<number>(), restricted: true, domLast: true };
		}
		const w = field.match(/^(\d+)W$/i);
		if (w) {
			const day = Number(w[1]);
			if (day < 1 || day > 31) {
				return { error: `day-of-month field "${field}": W day must be 1–31` };
			}
			return { values: new Set<number>(), restricted: true, domNearestWeekday: new Set([day]) };
		}
		if (/[LW#]/i.test(field)) {
			return {
				error: `day-of-month field "${field}": "L" and "<day>W" must be the whole field (no lists, ranges or steps; "L-<n>" offsets are not supported)`
			};
		}
	}

	if (fieldIndex === 4) {
		if (/^L$/i.test(field)) {
			return {
				error: `day-of-week field "L": bare "L" is not supported here — use e.g. "6L" for the last Saturday of the month`
			};
		}
		const nth = field.match(/^([A-Za-z]{3}|\d+)#(\d+)$/);
		if (nth) {
			const res = resolveToken(nth[1] as string, fieldIndex);
			if ('error' in res) return { error: `day-of-week field "${field}": ${res.error}` };
			if (res.value > 7) {
				return { error: `day-of-week field "${field}": weekday out of range (0–7)` };
			}
			const n = Number(nth[2]);
			if (n < 1 || n > 5) {
				return { error: `day-of-week field "${field}": "#" occurrence must be 1–5` };
			}
			return {
				values: new Set<number>(),
				restricted: true,
				dowNth: [{ weekday: res.value % 7, nth: n }]
			};
		}
		const last = field.match(/^([A-Za-z]{3}|\d+)L$/i);
		if (last) {
			const res = resolveToken(last[1] as string, fieldIndex);
			if ('error' in res) return { error: `day-of-week field "${field}": ${res.error}` };
			if (res.value > 7) {
				return { error: `day-of-week field "${field}": weekday out of range (0–7)` };
			}
			return {
				values: new Set<number>(),
				restricted: true,
				dowLast: new Set([res.value % 7])
			};
		}
		if (field.includes('#')) {
			return {
				error: `day-of-week field "${field}": "<weekday>#<n>" must be the whole field (no lists, ranges or steps)`
			};
		}
		if (field.includes('?')) {
			return {
				error: `day-of-week field "${field}": "?" must be the whole field (it means unrestricted, like "*")`
			};
		}
	}

	if (fieldIndex !== 2 && fieldIndex !== 4 && /[#?]/.test(field)) {
		return {
			error: `${label} field "${field}": "?" and "#" are only supported in the day-of-month/day-of-week fields`
		};
	}

	const parsed = parseNormalField(field, fieldIndex, min, max);
	if ('error' in parsed) return parsed;
	return { ...parsed, restricted: field !== '*' };
}

function expandAlias(expr: string): string | null {
	const trimmed = expr.trim();
	if (!trimmed.startsWith('@')) return trimmed;
	const fields = trimmed.split(/\s+/);
	if (fields.length !== 1) return null;
	return CRON_ALIASES[trimmed.toLowerCase()] ?? null;
}

function parseCronInternal(expr: string): { parts: CronParts } | { error: string } {
	const trimmed = expr.trim();
	if (!trimmed) {
		return {
			error: 'expression is empty (expected 5 fields: minute hour day-of-month month day-of-week)'
		};
	}
	if (trimmed.startsWith('@')) {
		const expanded = expandAlias(trimmed);
		if (!expanded) {
			const token = trimmed.split(/\s+/)[0] ?? trimmed;
			if (trimmed.split(/\s+/).length > 1) {
				return { error: `alias "${token}" must be the whole expression` };
			}
			return {
				error: `unknown alias "${token}" (supported: @yearly, @annually, @monthly, @weekly, @daily, @midnight, @hourly)`
			};
		}
		return parseCronInternal(expanded);
	}
	const fields = trimmed.split(/\s+/);
	if (fields.length === 6 || fields.length === 7) {
		return {
			error:
				'6/7-field expressions (with seconds and/or a year) are not supported: Quartu executes at 1-minute granularity (cron Worker trigger, native schedulers), so second-level schedules cannot be honoured honestly — use a 5-field expression'
		};
	}
	if (fields.length !== 5) {
		return {
			error: `expected 5 fields (minute hour day-of-month month day-of-week), got ${fields.length}`
		};
	}
	const parsed = fields.map((f, i) => parseFieldFull(f, i));
	for (const p of parsed) {
		if ('error' in p) return { error: p.error };
	}
	const sets = parsed as Array<Extract<ParsedField, { values: Set<number> }>>;
	const dow = sets[4]?.values as Set<number>;
	if (dow.has(7)) {
		dow.delete(7);
		dow.add(0);
	}
	return {
		parts: {
			minute: sets[0]?.values as Set<number>,
			hour: sets[1]?.values as Set<number>,
			dayOfMonth: sets[2]?.values as Set<number>,
			month: sets[3]?.values as Set<number>,
			dayOfWeek: dow,
			domRestricted: sets[2]?.restricted ?? true,
			dowRestricted: sets[4]?.restricted ?? true,
			domLast: sets[2]?.domLast ?? false,
			domNearestWeekday: sets[2]?.domNearestWeekday ?? new Set<number>(),
			dowLast: sets[4]?.dowLast ?? new Set<number>(),
			dowNth: sets[4]?.dowNth ?? []
		}
	};
}

export function parseCron(expr: string): CronParts | null {
	const result = parseCronInternal(expr);
	return 'parts' in result ? result.parts : null;
}

export function isValidCron(expr: string): boolean {
	return parseCron(expr) !== null;
}

export function isValidTimeZone(timezone: string): boolean {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: timezone });
		return true;
	} catch {
		return false;
	}
}

/** Human-readable reason `expr` is invalid, or null when it is valid. */
export function cronValidationError(expr: string): string | null {
	const result = parseCronInternal(expr);
	return 'error' in result ? result.error : null;
}

/**
 * Normalise an expression to its numeric 5-field form: aliases expanded,
 * JAN–DEC / SUN–SAT names replaced by numbers, whole-field `?` → `*`.
 * L/W/# specials keep their form (weekday names become numbers).
 * Returns null when the expression is invalid. Purely textual — the
 * normalised string parses to exactly the same schedule.
 */
export function normalizeCronExpr(expr: string): string | null {
	if (!isValidCron(expr)) return null;
	const expanded = expandAlias(expr);
	if (expanded === null) return null;
	const fields = expanded.trim().split(/\s+/);
	return fields
		.map((field, i) => {
			if (field === '?') return '*';
			if (i === 2 && /^L$/i.test(field)) return 'L';
			const w = i === 2 ? field.match(/^(\d+)W$/i) : null;
			if (w) return `${Number(w[1])}W`;
			if (i === 4) {
				const nth = field.match(/^([A-Za-z]{3}|\d+)#(\d+)$/);
				if (nth) {
					const res = resolveToken(nth[1] as string, i);
					if (!('error' in res)) return `${res.value}#${nth[2]}`;
				}
				const last = field.match(/^([A-Za-z]{3}|\d+)L$/i);
				if (last) {
					const res = resolveToken(last[1] as string, i);
					if (!('error' in res)) return `${res.value}L`;
				}
			}
			return field
				.split(',')
				.map((part) => {
					const slash = part.indexOf('/');
					const range = slash === -1 ? part : part.slice(0, slash);
					const suffix = slash === -1 ? '' : part.slice(slash);
					if (range === '*') return part;
					return (
						range
							.split('-')
							.map((tok) => {
								const res = resolveToken(tok, i);
								return 'error' in res ? tok : String(res.value);
							})
							.join('-') + suffix
					);
				})
				.join(',');
		})
		.join(' ');
}
