/**
 * Extended 5-field cron validation for CLI-side fast failures on `add` /
 * `add-http`, plus textual normalisation for `install`'s schtasks checks.
 * Same dialect the server accepts (see src/lib/cron.ts — keep parity):
 * wildcard, steps, values, ranges, comma lists; JAN–DEC / SUN–SAT names in
 * the month/day-of-week fields; @yearly/@annually/@monthly/@weekly/
 * @daily/@midnight/@hourly aliases; `?` (whole dom/dow field); dom `L` and
 * `<day>W`; dow `<weekday>L` and `<weekday>#<n>` (whole field only).
 * 6/7-field seconds/year forms are rejected explicitly: execution
 * granularity is 1 minute everywhere, so they cannot be honoured honestly.
 * The server re-validates authoritatively.
 */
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

function resolveToken(
	token: string,
	fieldIndex: number
): { value: number } | { error: string } {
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

function validateNormalField(field: string, fieldIndex: number, min: number, max: number): string | null {
	const label = FIELD_LABELS[fieldIndex];
	for (const part of field.split(',')) {
		if (!part) return `${label} field "${field}": empty list element`;
		const stepParts = part.split('/');
		if (stepParts.length > 2) return `${label} field "${field}": malformed step in "${part}"`;
		const [range, stepRaw] = stepParts as [string, string | undefined];
		const step = stepRaw === undefined ? 1 : Number(stepRaw);
		if (!Number.isInteger(step) || step < 1) {
			return `${label} field "${field}": step must be a positive integer in "${part}"`;
		}
		let lo: number;
		let hi: number;
		if (range === '*') {
			lo = min;
			hi = max;
		} else if (range.includes('-')) {
			const bounds = range.split('-');
			if (bounds.length !== 2 || !bounds[0] || !bounds[1]) {
				return `${label} field "${field}": malformed range "${part}"`;
			}
			const loRes = resolveToken(bounds[0], fieldIndex);
			if ('error' in loRes) return `${label} field "${field}": ${loRes.error}`;
			const hiRes = resolveToken(bounds[1], fieldIndex);
			if ('error' in hiRes) return `${label} field "${field}": ${hiRes.error}`;
			lo = loRes.value;
			hi = hiRes.value;
		} else {
			const res = resolveToken(range, fieldIndex);
			if ('error' in res) return `${label} field "${field}": ${res.error}`;
			lo = res.value;
			hi = stepRaw !== undefined ? max : res.value; // "N/step" means N..max
		}
		if (lo < min || hi > max || lo > hi) {
			return `${label} field "${field}": value out of range (${min}–${max}) in "${part}"`;
		}
	}
	return null;
}

function validateFieldFull(field: string, fieldIndex: number): string | null {
	const [min, max] = FIELD_RANGES[fieldIndex] as [number, number];
	const label = FIELD_LABELS[fieldIndex];

	if (fieldIndex === 2 || fieldIndex === 4) {
		if (field === '?') return null;
		if (field.includes('?')) {
			return `${label} field "${field}": "?" must be the whole field (it means unrestricted, like "*")`;
		}
	}

	if (fieldIndex === 2) {
		if (/^L$/i.test(field)) return null;
		const w = field.match(/^(\d+)W$/i);
		if (w) {
			const day = Number(w[1]);
			return day >= 1 && day <= 31 ? null : `day-of-month field "${field}": W day must be 1–31`;
		}
		if (/[LW#]/i.test(field)) {
			return `day-of-month field "${field}": "L" and "<day>W" must be the whole field (no lists, ranges or steps; "L-<n>" offsets are not supported)`;
		}
	}

	if (fieldIndex === 4) {
		if (/^L$/i.test(field)) {
			return `day-of-week field "L": bare "L" is not supported here — use e.g. "6L" for the last Saturday of the month`;
		}
		const nth = field.match(/^([A-Za-z]{3}|\d+)#(\d+)$/);
		if (nth) {
			const res = resolveToken(nth[1] as string, fieldIndex);
			if ('error' in res) return `day-of-week field "${field}": ${res.error}`;
			if (res.value > 7) return `day-of-week field "${field}": weekday out of range (0–7)`;
			const n = Number(nth[2]);
			return n >= 1 && n <= 5
				? null
				: `day-of-week field "${field}": "#" occurrence must be 1–5`;
		}
		const last = field.match(/^([A-Za-z]{3}|\d+)L$/i);
		if (last) {
			const res = resolveToken(last[1] as string, fieldIndex);
			if ('error' in res) return `day-of-week field "${field}": ${res.error}`;
			return res.value <= 7 ? null : `day-of-week field "${field}": weekday out of range (0–7)`;
		}
		if (field.includes('#')) {
			return `day-of-week field "${field}": "<weekday>#<n>" must be the whole field (no lists, ranges or steps)`;
		}
	}

	if (fieldIndex !== 2 && fieldIndex !== 4 && /[#?]/.test(field)) {
		return `${label} field "${field}": "?" and "#" are only supported in the day-of-month/day-of-week fields`;
	}

	return validateNormalField(field, fieldIndex, min, max);
}

function expandAlias(expr: string): string | null {
	const trimmed = expr.trim();
	if (!trimmed.startsWith('@')) return trimmed;
	const fields = trimmed.split(/\s+/);
	if (fields.length !== 1) return null;
	return CRON_ALIASES[trimmed.toLowerCase()] ?? null;
}

/** Human-readable reason `expr` is invalid, or null when it is valid. */
export function cronValidationError(expr: string): string | null {
	const trimmed = expr.trim();
	if (!trimmed) {
		return 'expression is empty (expected 5 fields: minute hour day-of-month month day-of-week)';
	}
	if (trimmed.startsWith('@')) {
		const token = trimmed.split(/\s+/)[0] ?? trimmed;
		if (trimmed.split(/\s+/).length > 1) {
			return `alias "${token}" must be the whole expression`;
		}
		if (!(trimmed.toLowerCase() in CRON_ALIASES)) {
			return `unknown alias "${token}" (supported: @yearly, @annually, @monthly, @weekly, @daily, @midnight, @hourly)`;
		}
		return null;
	}
	const fields = trimmed.split(/\s+/);
	if (fields.length === 6 || fields.length === 7) {
		return '6/7-field expressions (with seconds and/or a year) are not supported: Quartu executes at 1-minute granularity (cron Worker trigger, native schedulers), so second-level schedules cannot be honoured honestly — use a 5-field expression';
	}
	if (fields.length !== 5) {
		return `expected 5 fields (minute hour day-of-month month day-of-week), got ${fields.length}`;
	}
	for (let i = 0; i < fields.length; i++) {
		const error = validateFieldFull(fields[i] as string, i);
		if (error) return error;
	}
	return null;
}

export function isValidCron(expr: string): boolean {
	return cronValidationError(expr) === null;
}

/**
 * Normalise an expression to its numeric 5-field form: aliases expanded,
 * JAN–DEC / SUN–SAT names replaced by numbers, whole-field `?` → `*`.
 * L/W/# specials keep their form (weekday names become numbers).
 * Returns null when the expression is invalid.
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

export function isValidTimeZone(timezone: string): boolean {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: timezone });
		return true;
	} catch {
		return false;
	}
}
