import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb, getRunStats, listJobRunStats, verifyToken } from '#lib/server/db';

/**
 * Run statistics over a trailing window (default 30 days; ?days=, ?jobId=).
 * This JSON endpoint is the documented stats interface — no metrics exporter
 * (Prometheus/OTel) is built, by design, at personal-tool scale.
 */
export const GET: RequestHandler = async ({ request, url }) => {
	const token = bearerToken(request);
	if (!token) return json({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return json({ error: 'database not configured' }, { status: 503 });
	if (!(await verifyToken(db, token))) return json({ error: 'invalid token' }, { status: 401 });
	const daysRaw = Number(url.searchParams.get('days') ?? '');
	const days = Number.isFinite(daysRaw) && daysRaw > 0 ? daysRaw : undefined;
	const jobId = url.searchParams.get('jobId') ?? undefined;
	const overview = await getRunStats(db, { days });
	const perJob = jobId
		? { [jobId]: await getRunStats(db, { jobId, days }) }
		: await listJobRunStats(db, days);
	return json({ windowDays: overview.windowDays, overview, perJob });
};
