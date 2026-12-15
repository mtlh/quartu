import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import {
	bindTokenToMachine,
	checkAndBindTokenMachine,
	getDb,
	syncJobs,
	upsertMachine,
	verifyToken,
	type SyncJobInput
} from '#lib/server/db';

interface Body {
	machine?: { name?: string; os?: string; cliVersion?: string };
	jobs?: SyncJobInput[];
}

export const POST: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return json({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return json({ error: 'database not configured' }, { status: 503 });
	const verified = await verifyToken(db, token);
	if (!verified) return json({ error: 'invalid token' }, { status: 401 });

	const body = (await request.json().catch(() => null)) as Body | null;
	if (!body?.machine?.name || !Array.isArray(body.jobs)) {
		return json({ error: 'machine.name and jobs[] required' }, { status: 400 });
	}
	for (const job of body.jobs) {
		if (!job.nativeId || !job.name) {
			return json({ error: 'each job needs nativeId and name' }, { status: 400 });
		}
	}

	const bindError = await checkAndBindTokenMachine(db, verified, body.machine.name);
	if (bindError) return json({ error: bindError }, { status: 403 });

	const machineId = await upsertMachine(
		db,
		body.machine.name,
		body.machine.os ?? '',
		body.machine.cliVersion ?? ''
	);
	if (!verified.machineId) await bindTokenToMachine(db, verified.tokenId, machineId);
	// Server forces the local/imported shape: a machine token can never
	// register cloud/HTTP (server-executed) jobs or forge url/source fields.
	const forcedJobs = body.jobs.map((job) => ({
		...job,
		target: 'local',
		source: 'imported',
		url: null
	}));
	const jobIds = await syncJobs(db, machineId, forcedJobs);
	return json({ machineId, jobIds, accepted: body.jobs.length });
};
