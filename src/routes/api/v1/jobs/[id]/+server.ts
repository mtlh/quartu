import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { deleteJob, getDb, getJob, listRuns, patchJob, verifyToken } from '#lib/server/db';
import { nextRuns } from '#lib/cron';

type Authed = { db: D1Database } | { error: Response };

async function authed(request: Request): Promise<Authed> {
	const token = bearerToken(request);
	if (!token) return { error: json({ error: 'missing bearer token' }, { status: 401 }) };
	const db = getDb();
	if (!db) return { error: json({ error: 'database not configured' }, { status: 503 }) };
	if (!(await verifyToken(db, token)))
		return { error: json({ error: 'invalid token' }, { status: 401 }) };
	return { db };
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
		previews: job.enabled && job.cronExpr ? nextRuns(job.cronExpr, job.timezone, new Date(), 5) : []
	});
};

/**
 * Registry patch (web toggle + HTTP-job edits): {enabled} for any job;
 * {name,url,cronExpr,timezone} only for http jobs. See patchJob in db.ts.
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
	if (Object.keys(patch).length === 0)
		return json({ error: 'no editable fields supplied' }, { status: 400 });
	const result = await patchJob(a.db, params.id, patch);
	if ('error' in result) {
		return json({ error: result.error }, { status: result.error === 'job not found' ? 404 : 400 });
	}
	return json({ job: result });
};

/** Delete a registry job (+ its runs). Imported jobs reappear on next sync/import. */
export const DELETE: RequestHandler = async ({ request, params }) => {
	const a = await authed(request);
	if ('error' in a) return a.error;
	if (!(await deleteJob(a.db, params.id))) return json({ error: 'job not found' }, { status: 404 });
	return json({ ok: true, deleted: params.id });
};
