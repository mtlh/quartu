import { error, fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { DB_NOT_READY_ERROR, getDb, loadJobPage, setJobEnabled } from '#lib/server/db';
import { nextRuns } from '#lib/cron';
import { stringifyValue } from '#lib/text';

export const load: PageServerLoad = async ({ params }) => {
	const data = await loadJobPage(getDb(), params.id);
	const job = data.job;
	if (!job) error(404, 'Job not found');
	return {
		mode: data.mode,
		job,
		stats: data.stats,
		series: data.series,
		runs: data.runs,
		// Next-run preview computed from the cron expression (best effort; 370-day scan cap).
		previews: job.cronExpr ? nextRuns(job.cronExpr, job.timezone, new Date(), 5) : []
	};
};

export const actions: Actions = {
	toggle: async ({ request, params }) => {
		const form = await request.formData();
		const enabled = stringifyValue(form.get('enabled')) === 'true';
		try {
			await setJobEnabled(getDb(), params.id, enabled, { kind: 'session' });
			return { success: true };
		} catch (err) {
			console.error('setJobEnabled failed:', err);
			return fail(503, { error: DB_NOT_READY_ERROR });
		}
	},
	noop: () => fail(400, { error: 'noop' })
};
