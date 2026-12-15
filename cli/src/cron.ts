/**
 * Minimal 5-field cron validation for CLI-side fast failures on `add` /
 * `add-http`. Same numeric dialect the server accepts (wildcard, step,
 * value, range, range/step, comma lists — no month/day names); the server
 * re-validates authoritatively.
 */
const FIELD_RANGES: Array<[number, number]> = [
	[0, 59],
	[0, 23],
	[1, 31],
	[1, 12],
	[0, 7]
];

function isValidField(field: string, min: number, max: number): boolean {
	for (const part of field.split(',')) {
		if (!part) return false;
		const [range, stepRaw] = part.split('/');
		const step = stepRaw === undefined ? 1 : Number(stepRaw);
		if (!Number.isInteger(step) || step < 1) return false;
		let lo: number;
		let hi: number;
		if (range === '*') {
			lo = min;
			hi = max;
		} else if (/^\d+$/.test(range)) {
			lo = hi = Number(range);
			if (stepRaw !== undefined) hi = max;
		} else {
			const m = range.match(/^(\d+)-(\d+)$/);
			if (!m) return false;
			lo = Number(m[1]);
			hi = Number(m[2]);
		}
		if (lo < min || hi > max || lo > hi) return false;
	}
	return true;
}

export function isValidCron(expr: string): boolean {
	const fields = expr.trim().split(/\s+/);
	if (fields.length !== 5) return false;
	return fields.every((f, i) => {
		const [min, max] = FIELD_RANGES[i] as [number, number];
		return isValidField(f, min, max);
	});
}

export function isValidTimeZone(timezone: string): boolean {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: timezone });
		return true;
	} catch {
		return false;
	}
}
