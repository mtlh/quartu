import { isValidCron, normalizeCronExpr } from './cron.js';
import { localTimeZone, mergeScannedJobs, type ScannedJob } from './scan-shared.js';

/**
 * Pure user-crontab backend shared by Linux and macOS (the one native
 * scheduler both OSes ship). No process or filesystem access lives here:
 * {@link ./posix.js} adapts `crontab -l` / `crontab -` to these functions
 * behind an injectable command runner, so the whole backend is testable
 * on a Windows dev host.
 *
 * Opt-in namespace: a crontab line is Quartu-owned only when it ends with
 * the marker comment `# quartu:<segment>`. Everything else in the user's
 * crontab is foreign and is never parsed into a job, replaced, or removed.
 * A managed line commented out with a leading `#` is a disabled entry
 * (crontab has no enabled flag of its own), mirroring a disabled
 * Task Scheduler task on Windows.
 */

export const QUARTU_CRONTAB_MARKER_PREFIX = 'quartu:';

/** Trailing marker: ` # quartu:<segment>` at end of line. Segment is a single token. */
const MARKER_RE = /\s#\s*quartu:([A-Za-z0-9][A-Za-z0-9._-]*)\s*$/;

/** Strip characters that cannot appear in a marker segment (whitespace, '#', '/', ...). */
export function sanitizeQuartuSegment(id: string): string {
	return id
		.replace(/[^A-Za-z0-9._-]+/g, '-')
		.replace(/-+/g, '-')
		.replace(/^[\s.-]+/, '')
		.replace(/[\s.-]+$/, '');
}

/** Registry nativeId for a POSIX managed entry, e.g. `quartu:nightly-backup`. */
export function quartuNativeId(segment: string): string {
	return `${QUARTU_CRONTAB_MARKER_PREFIX}${segment}`;
}

/**
 * Resolve a user-supplied id/nativeId to the marker segment it targets.
 * Accepts a raw job id, a bare segment, or a `quartu:<segment>` nativeId.
 * Sanitization can never escape the namespace: the result is compared
 * token-for-token against trailing markers only.
 */
export function segmentFromQuartuRef(ref: string): string {
	const bare = ref.trim().startsWith(QUARTU_CRONTAB_MARKER_PREFIX)
		? ref.trim().slice(QUARTU_CRONTAB_MARKER_PREFIX.length)
		: ref;
	return sanitizeQuartuSegment(bare);
}

/** The marker segment on a crontab line, or null when the line is foreign. */
export function quartuMarkerSegment(line: string): string | null {
	const m = line.replace(/\r$/, '').match(MARKER_RE);
	return m ? (m[1] as string) : null;
}

export function isQuartuCrontabLine(line: string): boolean {
	return quartuMarkerSegment(line) !== null;
}

/**
 * Validate/normalize a cron expression for a user-crontab install.
 * Unlike schtasks, crontab speaks 5-field cron natively, so no translation
 * subset is needed: the expression is normalised with the shared extended
 * dialect (`normalizeCronExpr` — aliases expanded, JAN–DEC/SUN–SAT names →
 * numbers, `?` → `*`) and installed verbatim. The Quartz-style L/W/#
 * specials have no Vixie-cron equivalent and are refused, as are invalid
 * and 6/7-field expressions.
 */
export function cronToCrontab(expr: string): string | null {
	const normalized = normalizeCronExpr(expr);
	if (!normalized) return null;
	const fields = normalized.split(/\s+/);
	const dom = fields[2] ?? '';
	const dow = fields[4] ?? '';
	if (/^(L|\d+W)$/i.test(dom)) return null;
	if (/^(\d+)(L|#\d+)$/i.test(dow)) return null;
	return normalized;
}

export function unsupportedPosixCronMessage(expr: string): string {
	return `unsupported cron for crontab install: ${expr} — install a 5-field cron expression the user crontab can honour (aliases, JAN–DEC/SUN–SAT names and ? are normalised; L/W/# specials and 6/7-field forms are not supported) or create the crontab entry manually then \`quartu sync\``;
}

/** Render one managed crontab line: `<cron> <command> # quartu:<segment>`. */
export function renderManagedCrontabLine(input: {
	segment: string;
	cronExpr: string;
	command: string;
}): string {
	const cron = cronToCrontab(input.cronExpr);
	if (!cron) throw new Error(unsupportedPosixCronMessage(input.cronExpr));
	if (!input.segment || sanitizeQuartuSegment(input.segment) !== input.segment) {
		throw new Error(`Invalid Quartu crontab segment: ${input.segment}`);
	}
	return `${cron} ${input.command} ${markerComment(input.segment)}`;
}

export function markerComment(segment: string): string {
	return `# quartu:${segment}`;
}

/** Wrap one token in single quotes for /bin/sh (embedded ' -> '\'' ). */
export function quotePosixArg(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

export interface BuildPosixRunCommandInput {
	nodePath: string;
	cliEntry: string;
	configPath: string;
	id: string;
	trigger?: 'manual' | 'scheduled';
}

/**
 * The command installed in the crontab. Cron runs with a minimal
 * environment/PATH, so invoke node + the built cli.js by absolute path
 * (same rationale as the Windows schtasks /tr value), conceptually
 * `quartu run <id> --trigger scheduled`.
 */
export function buildPosixRunCommand(input: BuildPosixRunCommandInput): string {
	return [
		quotePosixArg(input.nodePath),
		quotePosixArg(input.cliEntry),
		'-c',
		quotePosixArg(input.configPath),
		'run',
		quotePosixArg(input.id),
		'--trigger',
		input.trigger ?? 'scheduled'
	].join(' ');
}

function splitLines(text: string): string[] {
	if (!text) return [];
	const lines = text.replace(/\r\n?/g, '\n').split('\n');
	// A single trailing newline is a terminator, not a blank line.
	while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
	return lines;
}

function joinLines(lines: string[]): string {
	return lines.length > 0 ? `${lines.join('\n')}\n` : '';
}

/**
 * Remove ONLY lines whose trailing marker segment matches `segment`
 * exactly (enabled or commented-out). Foreign lines — including other
 * Quartu segments and lookalikes such as `quartu:hello-world` when
 * removing `hello` — are preserved verbatim.
 */
export function removeManagedCrontabEntry(
	text: string,
	segment: string
): { text: string; removed: number } {
	const target = sanitizeQuartuSegment(segment);
	const lines = splitLines(text);
	const kept: string[] = [];
	let removed = 0;
	for (const line of lines) {
		if (target && quartuMarkerSegment(line) === target) {
			removed += 1;
			continue;
		}
		kept.push(line);
	}
	return { text: joinLines(kept), removed };
}

/**
 * Replace the managed entry for `input.segment` (or append it when absent),
 * preserving every foreign line verbatim.
 */
export function upsertManagedCrontabEntry(
	text: string,
	input: { segment: string; cronExpr: string; command: string }
): string {
	const line = renderManagedCrontabLine(input);
	const { text: without } = removeManagedCrontabEntry(text, input.segment);
	const lines = splitLines(without);
	lines.push(line);
	return joinLines(lines);
}

const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*\s*=/;
const MACRO_RE = /^@([A-Za-z]+)\b\s*(.*)$/;

interface ParsedManagedLine {
	segment: string;
	enabled: boolean;
	cronExpr: string | null;
	nativeSchedule: string;
	command: string;
}

function parseManagedLine(rawLine: string): ParsedManagedLine | null {
	const segment = quartuMarkerSegment(rawLine);
	if (!segment) return null;
	let enabled = true;
	let body = rawLine.replace(/\r$/, '');
	const trimmedStart = body.trimStart();
	if (trimmedStart.startsWith('#')) {
		enabled = false;
		body = trimmedStart.slice(1).trimStart();
	}
	// Strip the trailing marker comment itself.
	const withoutMarker = body.replace(MARKER_RE, '').trimEnd();
	if (!withoutMarker || ENV_ASSIGNMENT_RE.test(withoutMarker)) return null;

	const macro = withoutMarker.match(MACRO_RE);
	if (macro) {
		// Registry aliases (@daily etc.) are valid cronExprs in the extended
		// dialect; @reboot and unknown macros stay non-cron, schedule verbatim.
		const alias = `@${(macro[1] as string).toLowerCase()}`;
		return {
			segment,
			enabled,
			cronExpr: isValidCron(alias) ? alias : null,
			nativeSchedule: `@${macro[1]}`,
			command: (macro[2] ?? '').trim()
		};
	}
	const fields = withoutMarker.match(/^(\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(.*)$/);
	if (!fields) {
		// Malformed managed line: keep it visible verbatim rather than dropping the opt-in entry.
		return { segment, enabled, cronExpr: null, nativeSchedule: withoutMarker, command: withoutMarker };
	}
	const schedule = (fields[1] as string).trim();
	const command = (fields[2] as string).trim();
	return {
		segment,
		enabled,
		cronExpr: isValidCron(schedule) ? schedule.split(/\s+/).join(' ') : null,
		nativeSchedule: schedule,
		command
	};
}

/**
 * Parse a user crontab, discovering ONLY Quartu-managed entries.
 * Foreign lines (plain crons, env assignments, comments, marker-like
 * prose that is not a trailing marker) are ignored. The plaintext command
 * stays local in the returned jobs; use `toSyncJob` for the
 * metadata-only (fingerprint) wire shape, exactly like Windows scan.
 */
export function parseQuartuCrontab(
	text: string,
	opts: { timezone?: string } = {}
): ScannedJob[] {
	const timezone = opts.timezone ?? localTimeZone();
	const jobs: ScannedJob[] = [];
	for (const line of splitLines(text)) {
		const parsed = parseManagedLine(line);
		if (!parsed) continue;
		jobs.push({
			nativeId: quartuNativeId(parsed.segment),
			name: parsed.segment,
			cronExpr: parsed.cronExpr,
			timezone,
			command: parsed.command,
			enabled: parsed.enabled,
			source: 'imported',
			target: 'local',
			nextRunAt: null,
			lastStatus: null,
			nativeSchedule: parsed.nativeSchedule,
			scheduleType: 'crontab',
			lastRunAt: null,
			lastResult: null,
			status: parsed.enabled ? 'enabled' : 'disabled'
		});
	}
	return mergeScannedJobs(jobs);
}
