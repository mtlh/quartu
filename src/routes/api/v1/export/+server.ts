import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { buildRegistryExport, getDb, verifyToken } from '#lib/server/db';

/**
 * Owner registry export (versioned JSON, machine-token auth; the Settings
 * page download at /settings/export serves the same document to the signed-in
 * owner). Header values, commands, bodies and token hashes are excluded by
 * construction — see buildRegistryExport in db.ts. `quartu export` writes
 * this response to a file.
 */
export const GET: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return json({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return json({ error: 'database not configured' }, { status: 503 });
	if (!(await verifyToken(db, token))) return json({ error: 'invalid token' }, { status: 401 });
	return json(await buildRegistryExport(db));
};
