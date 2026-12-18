import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb, listAuditEvents, verifyToken } from '#lib/server/db';
import { jsonResponse } from '#lib/server/json';

/**
 * Recent audit events (machine-token auth, like every /api/v1 route; the
 * Settings page is the primary owner-facing surface and reads the same data).
 * Events are secret-free by construction — see recordAudit in db.ts.
 * ?limit= caps the page (default 50, max 200).
 */
export const GET: RequestHandler = async ({ request, url }) => {
	const token = bearerToken(request);
	if (!token) return jsonResponse({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return jsonResponse({ error: 'database not configured' }, { status: 503 });
	if (!(await verifyToken(db, token)))
		return jsonResponse({ error: 'invalid token' }, { status: 401 });
	const limitRaw = Number(url.searchParams.get('limit') ?? '');
	const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : undefined;
	return jsonResponse({ events: await listAuditEvents(db, limit) });
};
