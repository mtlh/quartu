import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import {
	bindTokenToMachine,
	checkAndBindTokenMachine,
	getDb,
	upsertMachine,
	verifyToken
} from '#lib/server/db';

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

	const bindError = await checkAndBindTokenMachine(db, verified, body.name);
	if (bindError) return json({ error: bindError }, { status: 403 });

	const machineId = await upsertMachine(db, body.name, body.os ?? '', body.cliVersion ?? '');
	if (!verified.machineId) await bindTokenToMachine(db, verified.tokenId, machineId);
	return json({ machineId });
};
