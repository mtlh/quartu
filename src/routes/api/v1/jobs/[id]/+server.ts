import { json } from '@sveltejs/kit';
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

type Authed = { db: D1Database; actor: { kind: 'machine'; ref: string } } | { error: Response };

async function authed(request: Request): Promise<Authed> {
	const token = bearerToken(request);
	if (!token) return { error: json({ error: 'missing bearer token' }, { status: 401 }) };
	const db = getDb();
	if (!db) return { error: json({ error: 'database not configured' }, { status: 503 }) };
	const verified = await verifyToken(db, token);
	if (!verified) return { error: json({ error: 'invalid token' }, { status: 401 }) };
	return { db, actor: { kind: 'machine', ref: verified.machineId ?? verified.tokenId } };
}

/** Job detail: the web /jobs/[id] data — definition, next-5 preview, run history. */
export const GET: RequestHandler = async ({ request, params }) => {
	const a = await authed(request);
	if ('error' in a) return a.error;
	const job = await getJob(a.db, params.id);
	if (!job) return json({ error: 'job not found' }, { status: 404 });
	return json({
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
		return json({ error: 'JSON body required' }, { status: 400 });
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
	} = {};
	if (body.enabled !== undefined) {
		if (typeof body.enabled !== 'boolean')
			return json({ error: 'enabled must be a boolean' }, { status: 400 });
		patch.enabled = body.enabled;
	}
	for (const key of ['name', 'url', 'cronExpr', 'timezone'] as const) {
		if (body[key] !== undefined) {
			if (typeof body[key] !== 'string')
				return json({ error: `${key} must be a string` }, { status: 400 });
			patch[key] = body[key];
		}
	}
	if (body.headers !== undefined) {
		if (body.headers === null || typeof body.headers !== 'object' || Array.isArray(body.headers))
			return json({ error: 'headers must be an object of name: value pairs' }, { status: 400 });
		patch.headers = body.headers as Record<string, string>;
	}
	if (typeof body.timeoutMs === 'number') patch.timeoutMs = body.timeoutMs;
	else if (body.timeoutMs !== undefined)
		return json({ error: 'timeoutMs must be a number' }, { status: 400 });
	const timeoutSeconds =
		typeof body.timeoutSeconds === 'number' ? body.timeoutSeconds : body.timeout;
	if (typeof timeoutSeconds === 'number') patch.timeoutSeconds = timeoutSeconds;
	else if (body.timeoutSeconds !== undefined || body.timeout !== undefined)
		return json({ error: 'timeout must be a number (seconds)' }, { status: 400 });
	if (body.expectBodyPrefix !== undefined) {
		if (body.expectBodyPrefix !== null && typeof body.expectBodyPrefix !== 'string')
			return json({ error: 'expectBodyPrefix must be a string or null' }, { status: 400 });
		patch.expectBodyPrefix = body.expectBodyPrefix as string | null;
	}
	if (body.method !== undefined) {
		if (typeof body.method !== 'string')
			return json({ error: 'method must be a string' }, { status: 400 });
		patch.method = body.method;
	}
	if (body.body !== undefined) {
		if (body.body !== null && typeof body.body !== 'string')
			return json({ error: 'body must be a string or null' }, { status: 400 });
		patch.body = body.body as string | null;
	}
	if (body.expectedStatus !== undefined) {
		if (
			body.expectedStatus !== null &&
			typeof body.expectedStatus !== 'number' &&
			typeof body.expectedStatus !== 'string'
		)
			return json({ error: 'expectedStatus must be a number or null' }, { status: 400 });
		patch.expectedStatus = body.expectedStatus as number | string | null;
	}
	if (Object.keys(patch).length === 0)
		return json({ error: 'no editable fields supplied' }, { status: 400 });
	const result = await patchJob(a.db, params.id, patch, a.actor);
	if ('error' in result) {
		return json({ error: result.error }, { status: result.error === 'job not found' ? 404 : 400 });
	}
	return json({ job: result });
};

/** Delete a registry job (+ its runs). Imported jobs reappear on next sync/import. */
export const DELETE: RequestHandler = async ({ request, params }) => {
	const a = await authed(request);
	if ('error' in a) return a.error;
	if (!(await deleteJob(a.db, params.id, a.actor)))
		return json({ error: 'job not found' }, { status: 404 });
	return json({ ok: true, deleted: params.id });
};
