import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { createHttpJob, getDb, loadDashboard, validateHttpJob } from '#lib/server/db';

export const load: PageServerLoad = async () => {
	return loadDashboard(getDb(), 'cloud');
};

export const actions: Actions = {
	createHttpJob: async ({ request }) => {
		const db = getDb();
		if (!db) return fail(503, { error: 'Database not configured — bind D1 first.' });
		const form = await request.formData();
		const input = {
			name: String(form.get('name') ?? ''),
			url: String(form.get('url') ?? ''),
			cronExpr: String(form.get('cron') ?? ''),
			timezone: String(form.get('timezone') ?? 'UTC')
		};
		const v = validateHttpJob(input);
		if ('error' in v) return fail(400, { error: v.error });
		const job = await createHttpJob(db, input);
		return { success: true, name: job.name };
	}
};
