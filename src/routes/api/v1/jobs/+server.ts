import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb, listJobs, verifyToken } from '#lib/server/db';
import { jsonResponse } from '#lib/server/json';

const ALLOWED_TARGETS = new Set(['local', 'cloud', 'http']);

/**
 * Registry read for the CLI (`quartu list/show/status/...`), the same data
 * the web dashboard renders. Machine-token auth, like every /api/v1 route:
 * the CLI is another access point to the owner's registry, not a lesser view.
 */
export const GET: RequestHandler = async ({ request, url }) => {
	const token = bearerToken(request);
	if (!token) return jsonResponse({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return jsonResponse({ error: 'database not configured' }, { status: 503 });
	if (!(await verifyToken(db, token)))
		return jsonResponse({ error: 'invalid token' }, { status: 401 });

	const targets = (url.searchParams.get('targets') ?? '')
		.split(',')
		.map((t) => t.trim())
		.filter(Boolean);
	if (targets.some((t) => !ALLOWED_TARGETS.has(t))) {
		return jsonResponse(
			{ error: 'targets must be a comma list of local|cloud|http' },
			{ status: 400 }
		);
	}
	const enabledRaw = url.searchParams.get('enabled');
	const enabled = enabledRaw === 'true' ? true : enabledRaw === 'false' ? false : undefined;
	const jobs = await listJobs(db, {
		targets: targets.length > 0 ? targets : undefined,
		search: url.searchParams.get('q') ?? undefined,
		enabled
	});
	return jsonResponse({ jobs });
};
