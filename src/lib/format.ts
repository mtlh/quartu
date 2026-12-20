const dateTime = new Intl.DateTimeFormat('en-GB', {
	day: 'numeric',
	month: 'short',
	year: 'numeric',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23',
	timeZone: 'UTC',
	timeZoneName: 'short'
});

/**
 * Short, fixed-format UTC date-time (e.g. “15 Dec 2026, 17:36 UTC”) for tables
 * and lists. The timezone is pinned so SSR and hydration render identically.
 */
export function formatDateTime(value: string | null | undefined): string {
	if (!value) return '—';
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? value : dateTime.format(date);
}

/** Human duration for run lengths: "850 ms", "3.2 s", "1 m 5 s". Null → "—". */
export function formatDurationMs(ms: number | null | undefined): string {
	if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '—';
	if (ms < 1000) return `${Math.round(ms)} ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, '')} s`;
	const totalSeconds = Math.round(ms / 1000);
	return `${Math.floor(totalSeconds / 60)} m ${totalSeconds % 60} s`;
}

/** Success rate 0–1 as a whole percent ("92%"); null → "—". */
export function formatPercent(rate: number | null | undefined): string {
	if (rate === null || rate === undefined || !Number.isFinite(rate)) return '—';
	return `${Math.round(Math.min(1, Math.max(0, rate)) * 100)}%`;
}

/** ISO value for `<time datetime>` attributes, or undefined when unparseable. */
export function dateTimeAttr(value: string | null | undefined): string | undefined {
	if (!value) return undefined;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
