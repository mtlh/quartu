import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb, loadDashboard } from '#lib/server/db';
import { isValidCron, nextRun } from '#lib/cron';

export const load: PageServerLoad = async () => {
	return loadDashboard(getDb(), 'cloud');
};

export const actions: Actions = {
	createHttpJob: async ({ request }) => {
		const db = getDb();
		if (!db) return fail(503, { error: 'Database not configured — bind D1 first.' });
		const form = await request.formData();
		const name = String(form.get('name') ?? '')
			.trim()
			.slice(0, 120);
		const urlRaw = String(form.get('url') ?? '').trim();
		const cronExpr = String(form.get('cron') ?? '').trim();
		const timezone = String(form.get('timezone') ?? 'UTC').trim() || 'UTC';
		if (!name) return fail(400, { error: 'Name is required.' });
		let url: URL;
		try {
			url = new URL(urlRaw);
			if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
		} catch {
			return fail(400, { error: 'Enter a valid http(s) URL.' });
		}
		if (!isValidCron(cronExpr)) {
			return fail(400, { error: `Invalid cron expression: ${cronExpr}` });
		}
		try {
			new Intl.DateTimeFormat('en-US', { timeZone: timezone });
		} catch {
			return fail(400, { error: `Unknown timezone: ${timezone}` });
		}
		const now = new Date().toISOString();
		const id = crypto.randomUUID();
		await db
			.prepare(
				`INSERT INTO jobs (id, name, target, machine_id, source, native_id, cron_expr, timezone,
				 command, url, cwd, native_schedule, enabled, tags, next_run_at, last_status, created_at, updated_at)
				 VALUES (?, ?, 'http', NULL, 'manual', NULL, ?, ?, '', ?, NULL, NULL, 1, '[]', ?, NULL, ?, ?)`
			)
			.bind(id, name, cronExpr, timezone, url.toString(), nextRun(cronExpr, timezone), now, now)
			.run();
		return { success: true, name };
	}
};
