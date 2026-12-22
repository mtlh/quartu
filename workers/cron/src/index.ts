/**
 * Quartu cron Worker: every minute, fires due HTTP jobs from the shared
 * Quartu D1 database and records runs. Cloud jobs are HTTP-only by design
 * (Workers cannot run arbitrary shell).
 *
 * Deploy separately from the web app:
 *   npx wrangler deploy -c workers/cron/wrangler.jsonc
 */
import { nextRun, sameWallMinute } from '../../../src/lib/cron.ts';
import {
	buildHttpRequestInit,
	HTTP_TIMEOUT_DEFAULT_MS,
	HTTP_TIMEOUT_MAX_MS,
	HTTP_TIMEOUT_MIN_MS,
	isSuccessfulHttpStatus,
	normalizeStoredExpectedStatus,
	normalizeStoredHttpMethod,
	parseJobHeaders
} from '../../../src/lib/http-job.ts';
import { findJitteredOccurrence } from '../../../src/lib/jitter-schedule.ts';
import { normalizeStoredJitterSeconds } from '../../../src/lib/jitter.ts';
import { normalizeHttpStatusCode } from '../../../src/lib/status-code.ts';
import {
	collectTelemetryEnv,
	SPAN_KIND,
	SPAN_STATUS,
	startTelemetry,
	withSpan
} from '../../../src/lib/telemetry.ts';
import type { Env } from './env.ts';
import { maybePruneOldRuns } from './retention.ts';

const HTTP_STATUS_ATTR = 'http.response.status_code';
const OUTCOME_ATTR = 'quartu.outcome';

interface DueJob {
	id: string;
	name: string;
	url: string;
	cron_expr: string;
	timezone: string;
	/** Stored JSON object of header name→value (values may be secrets; never logged). */
	headers: string | null;
	timeout_ms: number | null;
	expect_body_prefix: string | null;
	method: string | null;
	/** Raw request body (may be a secret; never logged). */
	body: string | null;
	expected_status: number | null;
	/** Per-job random delay before scheduled fires, whole seconds (0 = none). */
	jitter_seconds?: number | null;
}

const BODY_SNIPPET = 2000;
/** Cap for persisted run output (matches the column convention elsewhere). */
const RUN_OUTPUT_MAX_CHARS = 8000;

function jobTimeoutMs(job: DueJob): number {
	const ms = typeof job.timeout_ms === 'number' ? job.timeout_ms : HTTP_TIMEOUT_DEFAULT_MS;
	return Math.min(HTTP_TIMEOUT_MAX_MS, Math.max(HTTP_TIMEOUT_MIN_MS, ms));
}

/** Stored headers via the shared parser; log (secret-free) when none are usable. */
function jobHeaders(job: DueJob): Record<string, string> {
	const headers = parseJobHeaders(job.headers);
	if (job.headers && job.headers.trim() !== '{}' && Object.keys(headers).length === 0) {
		console.error(
			`quartu-cron: job ${job.name} (${job.id}) has no usable stored headers; sending none`
		);
	}
	return headers;
}

async function alert(env: Env, payload: Record<string, unknown>): Promise<void> {
	const url = env.QUARTU_ALERT_WEBHOOK_URL;
	if (!url) return;
	try {
		await withSpan(
			'quartu.alert.webhook',
			{
				'quartu.component': 'alert',
				'quartu.provider': 'webhook',
				'quartu.operation': 'alert',
				'http.request.method': 'POST'
			},
			async (span) => {
				const res = await fetch(url, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(payload),
					signal: AbortSignal.timeout(10_000)
				});
				span.setAttribute(HTTP_STATUS_ATTR, res.status);
				if (!res.ok) span.setStatus({ code: SPAN_STATUS.ERROR });
			},
			{ kind: SPAN_KIND.CLIENT }
		);
	} catch {
		// Alerts are best-effort; never fail the run recording.
	}
}

/** Read at most `limit` chars of a response body, then cancel — never buffer unbounded output. */
async function readBodyCapped(res: Response, limit: number): Promise<string> {
	if (!res.body) return '';
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let out = '';
	try {
		while (out.length < limit) {
			const { done, value } = await reader.read();
			if (done) break;
			out += decoder.decode(value, { stream: true });
		}
	} catch {
		// partial body is fine
	} finally {
		await reader.cancel().catch(() => undefined);
	}
	return out.slice(0, limit);
}

function safeHost(rawUrl: string): string | undefined {
	try {
		const url = new URL(rawUrl);
		return url.host || undefined;
	} catch {
		return undefined;
	}
}

async function fireJob(env: Env, job: DueJob, now: Date, nominal: Date = now): Promise<void> {
	const method = normalizeStoredHttpMethod(job.method);
	const startedAt = now.toISOString();
	await withSpan(
		'quartu.cron.http_job',
		{
			'quartu.component': 'cron',
			'quartu.operation': 'http_job',
			'quartu.provider': 'http',
			'quartu.job_id': job.id,
			'quartu.job_name': job.name,
			'http.request.method': method
		},
		async (span) => {
			let exitCode = 1;
			let httpStatusCode: number | null = null;
			let stdout = '';
			let stderr = '';
			try {
				const expectedStatus = normalizeStoredExpectedStatus(job.expected_status);
				// Upstream HTTP-job targets can be secret webhook URLs (token in the
				// path/query), so the span only records the sanitized host.
				const host = safeHost(job.url);
				const res = await withSpan(
					'quartu.http_job.fetch',
					{
						'quartu.provider': 'http',
						'quartu.operation': 'fetch',
						'quartu.job_id': job.id,
						'http.request.method': method,
						...(host ? { 'server.address': host } : {})
					},
					async (fetchSpan) => {
						const response = await fetch(
							job.url,
							buildHttpRequestInit({
								method,
								body: job.body,
								headers: jobHeaders(job),
								timeoutMs: jobTimeoutMs(job)
							})
						);
						fetchSpan.setAttribute(HTTP_STATUS_ATTR, response.status);
						// Judge the fetch by the job's own success rule: an explicit
						// expected status (e.g. 404) makes a 4xx/5xx response success,
						// matching the cron job root span's status/outcome.
						if (!isSuccessfulHttpStatus(response.status, expectedStatus)) {
							fetchSpan.setAttribute(OUTCOME_ATTR, 'error');
							fetchSpan.setStatus({ code: SPAN_STATUS.ERROR });
						} else {
							fetchSpan.setAttribute(OUTCOME_ATTR, 'ok');
							fetchSpan.setStatus({ code: SPAN_STATUS.OK });
						}
						return response;
					},
					{ kind: SPAN_KIND.CLIENT }
				);
				httpStatusCode = normalizeHttpStatusCode(res.status);
				exitCode = isSuccessfulHttpStatus(res.status, expectedStatus) ? 0 : 1;
				// HEAD responses and 204s have no body to read; skip the capped read
				// (an expected body-prefix on such a job would then simply not match).
				const body =
					method === 'HEAD' || res.status === 204 ? '' : await readBodyCapped(res, BODY_SNIPPET);
				stdout = `HTTP ${res.status} ${job.url}` + (body ? `\n${body}` : '');
				if (exitCode !== 0)
					stderr =
						expectedStatus !== null
							? `HTTP ${res.status} (expected ${expectedStatus})`
							: `HTTP ${res.status}`;
				// Body-aware success: an expected prefix distinguishes "progressed"
				// (200 with progress text) from a batch actually completing.
				const expected = (job.expect_body_prefix ?? '').trim();
				if (exitCode === 0 && expected && !body.trimStart().startsWith(expected)) {
					exitCode = 1;
					stderr = `expected body to start with ${JSON.stringify(expected)}`;
				}
			} catch (err) {
				stderr = err instanceof Error ? err.message : String(err);
			}
			const finishedAt = new Date().toISOString();
			const id = crypto.randomUUID();
			await withSpan(
				'quartu.db.record_run',
				{
					'db.system': 'd1',
					'db.operation': 'record_run',
					'quartu.component': 'db',
					'quartu.operation': 'record_run'
				},
				async () => {
					await env.DB.prepare(
						`INSERT INTO runs (id, job_id, started_at, finished_at, exit_code, http_status_code, trigger, stdout_truncated, stderr_truncated, created_at)
						 VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)`
					)
						.bind(
							id,
							job.id,
							startedAt,
							finishedAt,
							exitCode,
							httpStatusCode,
							stdout.slice(0, RUN_OUTPUT_MAX_CHARS),
							stderr.slice(0, RUN_OUTPUT_MAX_CHARS),
							finishedAt
						)
						.run();
					const next = nextRun(job.cron_expr, job.timezone, nominal);
					await env.DB.prepare(
						'UPDATE jobs SET last_run_at = ?, last_status = ?, last_status_code = ?, next_run_at = ?, updated_at = ? WHERE id = ?'
					)
						.bind(
							startedAt,
							exitCode === 0 ? 'ok' : 'failed',
							httpStatusCode,
							next,
							finishedAt,
							job.id
						)
						.run();
				}
			);
			if (httpStatusCode !== null) {
				span.setAttribute(HTTP_STATUS_ATTR, httpStatusCode);
			}
			span.setAttribute(OUTCOME_ATTR, exitCode === 0 ? 'ok' : 'error');
			if (exitCode !== 0) span.setStatus({ code: SPAN_STATUS.ERROR });
			if (exitCode !== 0) {
				await alert(env, {
					source: 'quartu-cron',
					jobId: job.id,
					jobName: job.name,
					url: job.url,
					exitCode,
					httpStatusCode,
					stderr,
					at: finishedAt
				});
			}
		}
	);
}

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => {
		setTimeout(resolve, ms);
	});

async function runDue(env: Env): Promise<void> {
	const actualNow = new Date();
	const tickMs = Math.floor(actualNow.getTime() / 60_000) * 60_000;
	const tick = new Date(tickMs);
	const res = await env.DB.prepare(
		`SELECT id, name, url, cron_expr, timezone, headers, timeout_ms, expect_body_prefix, method, body, expected_status, jitter_seconds FROM jobs
		 WHERE enabled = 1 AND target = 'http' AND url IS NOT NULL AND cron_expr IS NOT NULL`
	).all<DueJob>();
	const due: Array<{ job: DueJob; nominal: Date; delayMs: number }> = [];
	for (const job of res.results) {
		const occurrence = findJitteredOccurrence({
			jobId: job.id,
			cronExpr: job.cron_expr,
			timezone: job.timezone || 'UTC',
			jitterSeconds: normalizeStoredJitterSeconds(job.jitter_seconds),
			tickMs
		});
		if (occurrence) {
			due.push({
				job,
				nominal: new Date(occurrence.nominalMs),
				delayMs: Math.max(0, occurrence.fireMs - actualNow.getTime())
			});
		}
	}
	await Promise.all(
		due.map(async ({ job, nominal, delayMs }) => {
			try {
				if (delayMs > 0) await sleep(delayMs);
				// Dedupe: skip only if this same wall-clock minute already fired
				// (DST fall-back repeats a wall minute exactly 60 min later).
				// Frequent schedules (e.g. every minute) are unaffected.
				const recent = await env.DB.prepare(
					"SELECT started_at FROM runs WHERE job_id = ? AND started_at > datetime(?, '-2 hours') ORDER BY started_at DESC LIMIT 5"
				)
					.bind(job.id, tick.toISOString())
					.all<{ started_at: string }>();
				const alreadyFiredThisWallMinute = recent.results.some((r) =>
					sameWallMinute(new Date(r.started_at), tick, job.timezone || 'UTC')
				);
				if (alreadyFiredThisWallMinute) return;
				await fireJob(env, job, delayMs > 0 ? new Date() : actualNow, nominal);
			} catch (err) {
				// One job's failure must never skip the rest of this minute.
				console.error(`quartu-cron: job ${job.name} (${job.id}) failed:`, err);
			}
		})
	);
}

export default {
	scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): void {
		const telemetry = startTelemetry(collectTelemetryEnv(env));
		ctx.waitUntil(
			runDue(env).finally(async () => {
				await telemetry.flush();
			})
		);
		ctx.waitUntil(maybePruneOldRuns(env));
	}
};
