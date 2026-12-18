import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb, getRunSeries, getRunStats, listJobRunStats, verifyToken } from '#lib/server/db';
import type { SeriesBucketSize } from '#lib/run-series';
import { jsonResponse } from '#lib/server/json';

/**
 * Run statistics over a trailing window (default 30 days; ?days=, ?jobId=,
 * ?bucket=hour|day) plus the gap-filled time series behind the per-cron
 * graphs. This JSON endpoint is the documented stats interface — no metrics
 * exporter (Prometheus/OTel) is built, by design, at personal-tool scale.
 */
export const GET: RequestHandler = async ({ request, url }) => {
	const token = bearerToken(request);
	if (!token) return jsonResponse({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return jsonResponse({ error: 'database not configured' }, { status: 503 });
	if (!(await verifyToken(db, token)))
		return jsonResponse({ error: 'invalid token' }, { status: 401 });
	const daysRaw = Number(url.searchParams.get('days') ?? '');
	const days = Number.isFinite(daysRaw) && daysRaw > 0 ? daysRaw : undefined;
	const jobId = url.searchParams.get('jobId') ?? undefined;
	const bucketRaw = url.searchParams.get('bucket');
	const bucket: SeriesBucketSize | undefined =
		bucketRaw === 'hour' || bucketRaw === 'day' ? bucketRaw : undefined;
	const overview = await getRunStats(db, { days });
	const perJob = jobId
		? { [jobId]: await getRunStats(db, { jobId, days }) }
		: await listJobRunStats(db, days);
	const series = await getRunSeries(db, { jobId, days, bucket });
	return jsonResponse({ windowDays: overview.windowDays, overview, perJob, series });
};
