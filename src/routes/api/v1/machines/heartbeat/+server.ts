import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb, upsertMachine, verifyToken } from '#lib/server/db';

interface Body {
	name?: string;
	os?: string;
	cliVersion?: string;
}

export const POST: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return json({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return json({ error: 'database not configured' }, { status: 503 });
	const verified = await verifyToken(db, token);
	if (!verified) return json({ error: 'invalid token' }, { status: 401 });

	const body = (await request.json().catch(() => null)) as Body | null;
	if (!body?.name) return json({ error: 'machine name required' }, { status: 400 });

	const machineId = await upsertMachine(db, body.name, body.os ?? '', body.cliVersion ?? '');
	if (!verified.machineId) {
		await db
			.prepare('UPDATE api_tokens SET machine_id = ? WHERE id = ?')
			.bind(machineId, verified.tokenId)
			.run();
	}
	return json({ machineId });
};
