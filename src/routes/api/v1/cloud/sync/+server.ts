import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb } from '#lib/server/platform';
import { syncCloudJobs, verifyToken, type SyncJobInput } from '#lib/server/db';
import { withSpan } from '#lib/telemetry';
import { validateCloudSyncRequest } from '#lib/server/sync-input';
import { jsonResponse } from '#lib/server/json';

interface Body {
	jobs?: SyncJobInput[];
}

export const POST: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return jsonResponse({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return jsonResponse({ error: 'database not configured' }, { status: 503 });

	const verified = await verifyToken(db, token);
	if (!verified) {
		return jsonResponse({ error: 'invalid token' }, { status: 401 });
	}

	const body = (await request.json().catch(() => null)) as Body | null;
	if (!body) return jsonResponse({ error: 'JSON body required' }, { status: 400 });
	const inputError = validateCloudSyncRequest(body);
	if (inputError) return jsonResponse({ error: inputError }, { status: 400 });
	const jobs = body.jobs as SyncJobInput[];
	const accepted = await withSpan<number>(
		'quartu.sync.cloud_apply',
		{
			'quartu.component': 'api',
			'quartu.operation': 'cloud_sync',
			'quartu.provider': 'registry'
		},
		() =>
			syncCloudJobs(db, jobs, {
				kind: 'machine',
				ref: verified.machineId ?? verified.tokenId
			})
	);
	const jobIds: Record<string, string> = {};
	if (accepted > 0) {
		const rows = await db
			.prepare(
				"SELECT id, native_id FROM jobs WHERE source = 'cloudflare' AND machine_id IS NULL AND native_id IS NOT NULL"
			)
			.all<{ id: string; native_id: string }>();
		for (const row of rows.results) jobIds[row.native_id] = row.id;
	}
	return jsonResponse({ accepted, jobIds });
};
