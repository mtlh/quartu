import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb } from '#lib/server/platform';
import { syncCloudJobs, verifyToken, type SyncJobInput } from '#lib/server/db';
import { withSpan } from '#lib/telemetry';

interface Body {
	jobs?: SyncJobInput[];
}

export const POST: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return json({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return json({ error: 'database not configured' }, { status: 503 });

	const verified = await verifyToken(db, token);
	if (!verified) {
		return json({ error: 'invalid token' }, { status: 401 });
	}

	const body = (await request.json().catch(() => null)) as Body | null;
	if (!Array.isArray(body?.jobs) || body.jobs.length === 0) {
		// Empty payload would prune every imported cloud job (full-snapshot
		// semantics) — refuse it; delete jobs individually instead.
		return json({ error: 'jobs[] must be non-empty' }, { status: 400 });
	}
	for (const job of body.jobs) {
		if (!job.nativeId || !job.name || !job.cronExpr) {
			return json({ error: 'each job needs nativeId, name and cronExpr' }, { status: 400 });
		}
	}
	const jobs = body.jobs;
	const accepted = (await withSpan(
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
	)) as number;
	const jobIds: Record<string, string> = {};
	if (accepted > 0) {
		const rows = await db
			.prepare(
				"SELECT id, native_id FROM jobs WHERE source = 'cloudflare' AND machine_id IS NULL AND native_id IS NOT NULL"
			)
			.all<{ id: string; native_id: string }>();
		for (const row of rows.results ?? []) jobIds[row.native_id] = row.id;
	}
	return json({ accepted, jobIds });
};
