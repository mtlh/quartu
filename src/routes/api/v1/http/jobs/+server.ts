import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { createHttpJob, getDb, validateHttpJob, verifyToken } from '#lib/server/db';
import { withSpan } from '#lib/telemetry';
import { jsonResponse } from '#lib/server/json';

interface Body {
	name?: string;
	url?: string;
	cronExpr?: string;
	cron?: string;
	timezone?: string;
	enabled?: boolean;
	headers?: Record<string, string>;
	timeoutMs?: number;
	/** Seconds; converted to timeoutMs server-side. timeoutMs wins if both absent. */
	timeoutSeconds?: number;
	timeout?: number;
	expectBodyPrefix?: string | null;
	method?: string;
	httpMethod?: string;
	/** Request body sent as-is (secret-bearing; write-only, redacted on reads). */
	body?: string | null;
	data?: string | null;
	expectedStatus?: number | string | null;
	expectStatus?: number | string | null;
	jitterSeconds?: number | string | null;
	jitter?: number | string | null;
	ifNotExists?: boolean;
}

/**
 * Create an HTTP (web) cron job — the API twin of the web /cloud form
 * (quartu-cron Worker fires it). Same validation via validateHttpJob.
 * Deliberately a dedicated route, not /api/v1/sync: the local-sync endpoint
 * still forces every job it accepts to target=local/source=imported, so a
 * sync payload can never mint server-executed jobs.
 */
export const POST: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return jsonResponse({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return jsonResponse({ error: 'database not configured' }, { status: 503 });
	const verified = await verifyToken(db, token);
	if (!verified) return jsonResponse({ error: 'invalid token' }, { status: 401 });

	const body = (await request.json().catch(() => null)) as Body | null;
	if (!body) return jsonResponse({ error: 'JSON body required' }, { status: 400 });
	const input = {
		name: body.name ?? '',
		url: body.url ?? '',
		cronExpr: body.cronExpr ?? body.cron ?? '',
		timezone: body.timezone ?? 'UTC',
		headers: body.headers,
		timeoutMs: body.timeoutMs,
		timeoutSeconds: body.timeoutSeconds ?? body.timeout,
		expectBodyPrefix: body.expectBodyPrefix ?? undefined,
		method: body.method ?? body.httpMethod,
		body: body.body ?? body.data,
		expectedStatus: body.expectedStatus ?? body.expectStatus,
		jitterSeconds: body.jitterSeconds ?? body.jitter
	};
	const v = validateHttpJob(input);
	if ('error' in v) return jsonResponse({ error: v.error }, { status: 400 });
	// Idempotent upsert-by-name (scripted setup re-runs must not duplicate):
	// same name updates in place unless ifNotExists asks to leave it alone.
	const { job, created } = await withSpan<Awaited<ReturnType<typeof createHttpJob>>>(
		'quartu.http_job.upsert',
		{
			'quartu.component': 'api',
			'quartu.operation': 'upsert_http_job',
			'quartu.provider': 'registry'
		},
		() =>
			createHttpJob(
				db,
				{
					...input,
					headers: v.headers,
					timeoutMs: v.timeoutMs,
					expectBodyPrefix: v.expectBodyPrefix,
					method: v.method,
					body: v.body,
					expectedStatus: v.expectedStatus,
					jitterSeconds: v.jitterSeconds,
					enabled: body.enabled !== false,
					ifNotExists: body.ifNotExists === true
				},
				{ kind: 'machine', ref: verified.machineId ?? verified.tokenId }
			)
	);
	return jsonResponse({ job, created }, { status: created ? 201 : 200 });
};
