import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { bearerToken } from '#lib/server/auth';
import { getDb, recordRun, verifyToken } from '#lib/server/db';
import { cloudflareEnv } from '#lib/server/platform';

interface Body {
	nativeId?: string;
	exitCode?: number;
	stdout?: string;
	stderr?: string;
	startedAt?: string;
	finishedAt?: string;
	trigger?: string;
}

export const POST: RequestHandler = async ({ request }) => {
	const token = bearerToken(request);
	if (!token) return json({ error: 'missing bearer token' }, { status: 401 });
	const db = getDb();
	if (!db) return json({ error: 'database not configured' }, { status: 503 });
	const verified = await verifyToken(db, token);
	if (!verified) return json({ error: 'invalid token' }, { status: 401 });

	if (!verified.machineId) {
		return json({ error: 'machine token not bound yet — run quartu sync first' }, { status: 403 });
	}

	const body = (await request.json().catch(() => null)) as Body | null;
	if (!body?.nativeId || typeof body.exitCode !== 'number') {
		return json({ error: 'nativeId and numeric exitCode required' }, { status: 400 });
	}
	const now = new Date().toISOString();
	const runId = await recordRun(db, {
		nativeId: body.nativeId,
		machineId: verified.machineId,
		exitCode: body.exitCode,
		stdout: body.stdout ?? '',
		stderr: body.stderr ?? '',
		startedAt: body.startedAt ?? now,
		finishedAt: body.finishedAt ?? now,
		trigger: body.trigger ?? 'scheduled'
	});
	if (!runId) return json({ error: 'job not found for nativeId — sync first' }, { status: 404 });

	// Optional failure alert (QUARTU_ALERT_WEBHOOK_URL secret). Best-effort.
	const webhook = cloudflareEnv().QUARTU_ALERT_WEBHOOK_URL;
	if (webhook && body.exitCode !== 0) {
		try {
			await fetch(webhook, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					source: 'quartu',
					jobNativeId: body.nativeId,
					runId,
					exitCode: body.exitCode,
					stderr: (body.stderr ?? '').slice(0, 2000),
					at: body.finishedAt ?? now
				}),
				signal: AbortSignal.timeout(10_000)
			});
		} catch {
			// never fail run reporting because an alert endpoint is down
		}
	}
	return json({ runId });
};
