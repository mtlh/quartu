import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb, listRuns, recordRun, verifyToken } from '#lib/server/db';
import { cloudflareEnv } from '#lib/server/platform';
import { SPAN_KIND, SPAN_STATUS, withSpan } from '#lib/telemetry';
import { validateRunReport } from '#lib/server/sync-input';
import { jsonResponse } from '#lib/server/json';

interface Body {
	nativeId?: string;
	exitCode?: number;
	// No stdout/stderr fields: local run output is never uploaded or stored.
	startedAt?: string;
	finishedAt?: string;
	trigger?: string;
}

/** Run history (web /runs + job-page history), newest first. ?jobId=&limit= */
export const GET: RequestHandler = async ({ request, url }) => {
	const token = bearerToken(request);
	if (!token) return jsonResponse({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return jsonResponse({ error: 'database not configured' }, { status: 503 });
	if (!(await verifyToken(db, token)))
		return jsonResponse({ error: 'invalid token' }, { status: 401 });
	const limitRaw = Number(url.searchParams.get('limit') ?? '');
	return jsonResponse({
		runs: await listRuns(db, {
			jobId: url.searchParams.get('jobId') ?? undefined,
			limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : undefined
		})
	});
};

export const POST: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return jsonResponse({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return jsonResponse({ error: 'database not configured' }, { status: 503 });
	const verified = await verifyToken(db, token);
	if (!verified) return jsonResponse({ error: 'invalid token' }, { status: 401 });

	if (!verified.machineId) {
		return jsonResponse(
			{ error: 'machine token not bound yet — run quartu sync first' },
			{ status: 403 }
		);
	}

	const body = (await request.json().catch(() => null)) as Body | null;
	if (!body) return jsonResponse({ error: 'JSON body required' }, { status: 400 });
	const inputError = validateRunReport(body);
	if (inputError) return jsonResponse({ error: inputError }, { status: 400 });
	const nativeId = body.nativeId as string;
	const exitCode = body.exitCode as number;
	const now = new Date().toISOString();
	// Metadata-only: local stdout/stderr are never accepted or stored, even
	// if a client sends them in the body.
	const runId = await recordRun(db, {
		nativeId,
		machineId: verified.machineId,
		exitCode,
		startedAt: body.startedAt ?? now,
		finishedAt: body.finishedAt ?? now,
		trigger: body.trigger ?? 'scheduled'
	});
	if (!runId)
		return jsonResponse({ error: 'job not found for nativeId — sync first' }, { status: 404 });

	// Optional failure alert (QUARTU_ALERT_WEBHOOK_URL secret). Best-effort.
	const webhook = cloudflareEnv().QUARTU_ALERT_WEBHOOK_URL;
	if (webhook && exitCode !== 0) {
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
					const res = await fetch(webhook, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({
							source: 'quartu',
							jobNativeId: nativeId,
							runId,
							exitCode,
							at: body.finishedAt ?? now
						}),
						signal: AbortSignal.timeout(10_000)
					});
					span.setAttribute('http.response.status_code', res.status);
					if (!res.ok) span.setStatus({ code: SPAN_STATUS.ERROR });
				},
				{ kind: SPAN_KIND.CLIENT }
			);
		} catch {
			// never fail run reporting because an alert endpoint is down
		}
	}
	return jsonResponse({ runId });
};
