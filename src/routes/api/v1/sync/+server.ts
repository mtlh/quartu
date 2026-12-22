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
import { withSpan } from '#lib/telemetry';
import { validateSyncRequest } from '#lib/server/sync-input';
import { jsonResponse } from '#lib/server/json';

interface Body {
	machine?: { name?: string; os?: string; cliVersion?: string };
	jobs?: SyncJobInput[];
}

export const POST: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return jsonResponse({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return jsonResponse({ error: 'database not configured' }, { status: 503 });
	const verified = await verifyToken(db, token);
	if (!verified) return jsonResponse({ error: 'invalid token' }, { status: 401 });

	const body = (await request.json().catch(() => null)) as Body | null;
	if (!body) return jsonResponse({ error: 'JSON body required' }, { status: 400 });
	const inputError = validateSyncRequest(body);
	if (inputError) return jsonResponse({ error: inputError }, { status: 400 });
	const machine = body.machine as { name: string; os?: string; cliVersion?: string };
	const jobs = body.jobs as SyncJobInput[];

	const bindError = await checkAndBindTokenMachine(db, verified, machine.name);
	if (bindError) return jsonResponse({ error: bindError }, { status: 403 });

	const machineId = await upsertMachine(
		db,
		machine.name,
		machine.os ?? '',
		machine.cliVersion ?? ''
	);
	if (!verified.machineId) await bindTokenToMachine(db, verified.tokenId, machineId);
	// Server forces the local/imported shape from an explicit allowlist: a
	// machine token can never register cloud/HTTP (server-executed) jobs or
	// forge url/source/cwd/tags fields. `command` is passed only so legacy
	// clients' plaintext can be hashed server-side and discarded (see
	// resolveCommandFingerprint) — current clients send only the fingerprint.
	const forcedJobs = jobs.map((job) => ({
		nativeId: job.nativeId,
		name: job.name,
		cronExpr: job.cronExpr ?? null,
		timezone: job.timezone ?? null,
		commandFingerprint: job.commandFingerprint ?? null,
		// eslint-disable-next-line @typescript-eslint/no-deprecated -- legacy plaintext command is hashed and discarded
		command: typeof job.command === 'string' ? job.command : '',
		enabled: job.enabled,
		target: 'local',
		source: 'imported',
		url: null,
		cwd: null,
		nativeSchedule: job.nativeSchedule ?? null,
		jitterSeconds: job.jitterSeconds ?? 0,
		nextRunAt: job.nextRunAt ?? null,
		lastStatus: job.lastStatus ?? null,
		tags: []
	}));
	const jobIds = await withSpan<Record<string, string>>(
		'quartu.sync.apply',
		{
			'quartu.component': 'api',
			'quartu.operation': 'sync',
			'quartu.provider': 'registry'
		},
		() => syncJobs(db, machineId, forcedJobs)
	);
	return jsonResponse({ machineId, jobIds, accepted: jobs.length });
};
