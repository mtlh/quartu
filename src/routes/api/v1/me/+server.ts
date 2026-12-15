import { cloudflareEnv } from '#lib/server/platform';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken, ownerToken, safeEqual } from '#lib/server/auth';
import { getDb, verifyToken } from '#lib/server/db';

export const GET: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return json({ error: 'missing bearer token' }, { status: 401 });
	const env = cloudflareEnv();
	const owner = ownerToken(env);
	if (owner && safeEqual(token, owner)) {
		return json({ ok: true, machine: null, via: 'owner' });
	}
	const db = getDb();
	if (!db) return json({ error: 'database not configured' }, { status: 503 });
	const verified = await verifyToken(db, token);
	if (!verified) return json({ error: 'invalid token' }, { status: 401 });
	let machine: { id: string; name: string } | null = null;
	if (verified.machineId) {
		const row = await db
			.prepare('SELECT id, name FROM machines WHERE id = ?')
			.bind(verified.machineId)
			.first<{ id: string; name: string }>();
		machine = row ?? null;
	}
	return json({ ok: true, machine, via: 'machine-token' });
};
