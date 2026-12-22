import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import {
	deleteJob,
	getDb,
	getJob,
	getRunSeries,
	getRunStats,
	listRuns,
	patchJob,
	verifyToken
} from '#lib/server/db';
import { nextRuns } from '#lib/cron';
import { jsonResponse } from '#lib/server/json';

const JOB_NOT_FOUND = 'job not found';

type Authed = { db: D1Database; actor: { kind: 'machine'; ref: string } } | { error: Response };

async function authed(request: Request): Promise<Authed> {
	const token = bearerToken(request);
	if (!token) return { error: jsonResponse({ error: 'missing bearer token' }, { status: 401 }) };
	const db = getDb();
	if (!db) return { error: jsonResponse({ error: 'database not configured' }, { status: 503 }) };
	const verified = await verifyToken(db, token);
	if (!verified) return { error: jsonResponse({ error: 'invalid token' }, { status: 401 }) };
	return { db, actor: { kind: 'machine', ref: verified.machineId ?? verified.tokenId } };
}

/** Job detail: the web /jobs/[id] data — definition, next-5 preview, run history. */
export const GET: RequestHandler = async ({ request, params }) => {
	const a = await authed(request);
	if ('error' in a) return a.error;
	const job = await getJob(a.db, params.id);
	if (!job) return jsonResponse({ error: JOB_NOT_FOUND }, { status: 404 });
	return jsonResponse({
		job,
		runs: await listRuns(a.db, { jobId: job.id }),
		stats: await getRunStats(a.db, { jobId: job.id }),
		series: await getRunSeries(a.db, { jobId: job.id }),
		previews: job.enabled && job.cronExpr ? nextRuns(job.cronExpr, job.timezone, new Date(), 5) : []
	});
};

/**
 * Registry patch (web toggle + HTTP-job edits): {enabled} for any job;
 * {name,url,cronExpr,timezone,headers,timeoutMs|timeoutSeconds,expectBodyPrefix,
 * method,body,expectedStatus} only for http jobs. See patchJob in db.ts.
 * Header values and bodies are write-only: responses always redact them.
 */
export const PATCH: RequestHandler = async ({ request, params }) => {
	const a = await authed(request);
	if ('error' in a) return a.error;
	const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== 'object')
		return jsonResponse({ error: 'JSON body required' }, { status: 400 });
	const patch: {
		enabled?: boolean;
		name?: string;
		url?: string;
		cronExpr?: string;
		timezone?: string;
		headers?: Record<string, string>;
		timeoutMs?: number;
		timeoutSeconds?: number;
		expectBodyPrefix?: string | null;
		method?: string;
		body?: string | null;
		expectedStatus?: number | string | null;
		jitterSeconds?: number | string | null;
	} = {};
	if (body.enabled !== undefined) {
		if (typeof body.enabled !== 'boolean')
			return jsonResponse({ error: 'enabled must be a boolean' }, { status: 400 });
		patch.enabled = body.enabled;
	}
	for (const key of ['name', 'url', 'cronExpr', 'timezone'] as const) {
		if (body[key] !== undefined) {
			if (typeof body[key] !== 'string')
				return jsonResponse({ error: `${key} must be a string` }, { status: 400 });
			patch[key] = body[key];
		}
	}
	if (body.headers !== undefined) {
		if (body.headers === null || typeof body.headers !== 'object' || Array.isArray(body.headers))
			return jsonResponse(
				{ error: 'headers must be an object of name: value pairs' },
				{ status: 400 }
			);
		patch.headers = body.headers as Record<string, string>;
	}
	if (typeof body.timeoutMs === 'number') patch.timeoutMs = body.timeoutMs;
	else if (body.timeoutMs !== undefined)
		return jsonResponse({ error: 'timeoutMs must be a number' }, { status: 400 });
	const timeoutSeconds =
		typeof body.timeoutSeconds === 'number' ? body.timeoutSeconds : body.timeout;
	if (typeof timeoutSeconds === 'number') patch.timeoutSeconds = timeoutSeconds;
	else if (body.timeoutSeconds !== undefined || body.timeout !== undefined)
		return jsonResponse({ error: 'timeout must be a number (seconds)' }, { status: 400 });
	if (body.expectBodyPrefix !== undefined) {
		if (body.expectBodyPrefix !== null && typeof body.expectBodyPrefix !== 'string')
			return jsonResponse({ error: 'expectBodyPrefix must be a string or null' }, { status: 400 });
		patch.expectBodyPrefix = body.expectBodyPrefix;
	}
	if (body.method !== undefined) {
		if (typeof body.method !== 'string')
			return jsonResponse({ error: 'method must be a string' }, { status: 400 });
		patch.method = body.method;
	}
	if (body.body !== undefined) {
		if (body.body !== null && typeof body.body !== 'string')
			return jsonResponse({ error: 'body must be a string or null' }, { status: 400 });
		patch.body = body.body;
	}
	if (body.expectedStatus !== undefined) {
		if (
			body.expectedStatus !== null &&
			typeof body.expectedStatus !== 'number' &&
			typeof body.expectedStatus !== 'string'
		)
			return jsonResponse({ error: 'expectedStatus must be a number or null' }, { status: 400 });
		patch.expectedStatus = body.expectedStatus;
	}
	const jitterRaw = body.jitterSeconds !== undefined ? body.jitterSeconds : body.jitter;
	if (jitterRaw !== undefined) {
		if (jitterRaw !== null && typeof jitterRaw !== 'number' && typeof jitterRaw !== 'string')
			return jsonResponse(
				{ error: 'jitterSeconds must be a number, numeric string or null' },
				{ status: 400 }
			);
		patch.jitterSeconds = jitterRaw;
	}
	if (Object.keys(patch).length === 0)
		return jsonResponse({ error: 'no editable fields supplied' }, { status: 400 });
	const result = await patchJob(a.db, params.id, patch, a.actor);
	if ('error' in result) {
		return jsonResponse(
			{ error: result.error },
			{ status: result.error === JOB_NOT_FOUND ? 404 : 400 }
		);
	}
	return jsonResponse({ job: result });
};

/** Delete a registry job (+ its runs). Imported jobs reappear on next sync/import. */
export const DELETE: RequestHandler = async ({ request, params }) => {
	const a = await authed(request);
	if ('error' in a) return a.error;
	if (!(await deleteJob(a.db, params.id, a.actor)))
		return jsonResponse({ error: JOB_NOT_FOUND }, { status: 404 });
	return jsonResponse({ ok: true, deleted: params.id });
};
