import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb, verifyToken } from '#lib/server/db';
import { jsonResponse } from '#lib/server/json';

export const GET: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return jsonResponse({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return jsonResponse({ error: 'database not configured' }, { status: 503 });
	const verified = await verifyToken(db, token);
	if (!verified) return jsonResponse({ error: 'invalid token' }, { status: 401 });
	let machine: { id: string; name: string } | null = null;
	if (verified.machineId) {
		const row = await db
			.prepare('SELECT id, name FROM machines WHERE id = ?')
			.bind(verified.machineId)
			.first<{ id: string; name: string }>();
		machine = row ?? null;
	}
	return jsonResponse({ ok: true, machine, via: 'machine-token' });
};
