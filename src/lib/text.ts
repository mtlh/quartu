/**
 * Coerce an untrusted runtime value to text exactly as `String(value)` does.
 * Centralised for values coming from D1 rows, form data and JSON payloads.
 */
export function stringifyValue(value: unknown): string {
	return String(value);
}
