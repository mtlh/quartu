/**
 * Quartu cron Worker: every minute, fires due HTTP jobs from the shared
 * Quartu D1 database and records runs. Cloud jobs are HTTP-only by design
 * (Workers cannot run arbitrary shell).
 *
 * Deploy separately from the web app:
 *   npx wrangler deploy -c workers/cron/wrangler.jsonc
 */
import { cronMatches, nextRun, sameWallMinute } from '../../../src/lib/cron.ts';

interface Env {
	DB: D1Database;
	QUARTU_ALERT_WEBHOOK_URL?: string;
}

interface DueJob {
	id: string;
	name: string;
	url: string;
	cron_expr: string;
	timezone: string;
}

const FETCH_TIMEOUT_MS = 15_000;
const BODY_SNIPPET = 2000;

async function alert(env: Env, payload: Record<string, unknown>): Promise<void> {
	const url = env.QUARTU_ALERT_WEBHOOK_URL;
	if (!url) return;
	try {
		await fetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(payload),
			signal: AbortSignal.timeout(10_000)
		});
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

async function fireJob(env: Env, job: DueJob, now: Date): Promise<void> {
	const startedAt = now.toISOString();
	let exitCode = 1;
	let stdout = '';
	let stderr = '';
	try {
		const res = await fetch(job.url, {
			method: 'GET',
			redirect: 'follow',
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
		});
		exitCode = res.status >= 200 && res.status < 400 ? 0 : 1;
		const body = await readBodyCapped(res, BODY_SNIPPET);
		stdout = `HTTP ${res.status} ${job.url}` + (body ? `\n${body}` : '');
		if (exitCode !== 0) stderr = `HTTP ${res.status}`;
	} catch (err) {
		stderr = err instanceof Error ? err.message : String(err);
	}
	const finishedAt = new Date().toISOString();
	const id = crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO runs (id, job_id, started_at, finished_at, exit_code, trigger, stdout_truncated, stderr_truncated, created_at)
		 VALUES (?, ?, ?, ?, ?, 'scheduled', ?, ?, ?)`
	)
		.bind(
			id,
			job.id,
			startedAt,
			finishedAt,
			exitCode,
			stdout.slice(0, 8000),
			stderr.slice(0, 8000),
			finishedAt
		)
		.run();
	const next = nextRun(job.cron_expr, job.timezone, now);
	await env.DB.prepare(
		'UPDATE jobs SET last_run_at = ?, last_status = ?, next_run_at = ?, updated_at = ? WHERE id = ?'
	)
		.bind(startedAt, exitCode === 0 ? 'ok' : 'failed', next, finishedAt, job.id)
		.run();
	if (exitCode !== 0) {
		await alert(env, {
			source: 'quartu-cron',
			jobId: job.id,
			jobName: job.name,
			url: job.url,
			exitCode,
			stderr,
			at: finishedAt
		});
	}
}

async function runDue(env: Env): Promise<void> {
	const now = new Date();
	now.setUTCSeconds(0, 0);
	const res = await env.DB.prepare(
		`SELECT id, name, url, cron_expr, timezone FROM jobs
		 WHERE enabled = 1 AND target = 'http' AND url IS NOT NULL AND cron_expr IS NOT NULL`
	).all<DueJob>();
	for (const job of res.results ?? []) {
		if (cronMatches(job.cron_expr, now, job.timezone || 'UTC')) {
			try {
				// Dedupe: skip only if this same wall-clock minute already fired
				// (DST fall-back repeats a wall minute exactly 60 min later).
				// Frequent schedules (e.g. every minute) are unaffected.
				const recent = await env.DB.prepare(
					"SELECT started_at FROM runs WHERE job_id = ? AND started_at > datetime(?, '-2 hours') ORDER BY started_at DESC LIMIT 5"
				)
					.bind(job.id, now.toISOString())
					.all<{ started_at: string }>();
				const alreadyFiredThisWallMinute = (recent.results ?? []).some((r) =>
					sameWallMinute(new Date(r.started_at), now, job.timezone || 'UTC')
				);
				if (alreadyFiredThisWallMinute) continue;
				await fireJob(env, job, now);
			} catch (err) {
				// One job's failure must never skip the rest of this minute.
				console.error(`quartu-cron: job ${job.name} (${job.id}) failed:`, err);
			}
		}
	}
}

export default {
	async scheduled(_event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
		ctx.waitUntil(runDue(env));
	}
};
