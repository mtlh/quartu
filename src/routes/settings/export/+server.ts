import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { buildRegistryExport, getDb } from '#lib/server/db';

/**
 * Owner-only export download (session-authenticated by hooks.server.ts: this
 * path is not public). Serves the same redacted, versioned JSON document as
 * GET /api/v1/export. Header values are never included.
 */
export const GET: RequestHandler = async () => {
	const db = getDb();
	if (!db) error(503, 'Database not configured');
	const data = await buildRegistryExport(db);
	const stamp = data.exportedAt.slice(0, 10);
	return new Response(JSON.stringify(data, null, 2), {
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'content-disposition': `attachment; filename="quartu-export-${stamp}.json"`,
			'cache-control': 'no-store'
		}
	});
};
