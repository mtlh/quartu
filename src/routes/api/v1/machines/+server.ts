import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb, listMachines, verifyToken } from '#lib/server/db';

/** Registered machines (web overview/settings view), machine-token auth. */
export const GET: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return json({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return json({ error: 'database not configured' }, { status: 503 });
	if (!(await verifyToken(db, token))) return json({ error: 'invalid token' }, { status: 401 });
	return json({ machines: await listMachines(db) });
};
