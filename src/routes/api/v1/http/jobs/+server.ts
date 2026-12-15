import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { createHttpJob, getDb, validateHttpJob, verifyToken } from '#lib/server/db';

interface Body {
	name?: string;
	url?: string;
	cronExpr?: string;
	cron?: string;
	timezone?: string;
	enabled?: boolean;
}

/**
 * Create an HTTP (web) cron job — the API twin of the web /cloud form
 * (quartu-cron Worker fires it). Same validation via validateHttpJob.
 * Deliberately a dedicated route, not /api/v1/sync: the local-sync endpoint
 * still forces every job it accepts to target=local/source=imported, so a
 * sync payload can never mint server-executed jobs.
 */
export const POST: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return json({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return json({ error: 'database not configured' }, { status: 503 });
	if (!(await verifyToken(db, token))) return json({ error: 'invalid token' }, { status: 401 });

	const body = (await request.json().catch(() => null)) as Body | null;
	if (!body) return json({ error: 'JSON body required' }, { status: 400 });
	const input = {
		name: body.name ?? '',
		url: body.url ?? '',
		cronExpr: body.cronExpr ?? body.cron ?? '',
		timezone: body.timezone ?? 'UTC'
	};
	const v = validateHttpJob(input);
	if ('error' in v) return json({ error: v.error }, { status: 400 });
	const job = await createHttpJob(db, { ...input, enabled: body.enabled !== false });
	return json({ job }, { status: 201 });
};
