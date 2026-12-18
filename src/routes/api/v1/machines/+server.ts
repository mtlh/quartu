import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb, listMachines, verifyToken } from '#lib/server/db';
import { jsonResponse } from '#lib/server/json';

/** Registered machines (web overview/settings view), machine-token auth. */
export const GET: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return jsonResponse({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return jsonResponse({ error: 'database not configured' }, { status: 503 });
	if (!(await verifyToken(db, token)))
		return jsonResponse({ error: 'invalid token' }, { status: 401 });
	return jsonResponse({ machines: await listMachines(db) });
};
