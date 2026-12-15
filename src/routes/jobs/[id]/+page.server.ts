import { error, fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb, loadDashboard, setJobEnabled } from '#lib/server/db';
import { nextRuns } from '#lib/cron';

export const load: PageServerLoad = async ({ params }) => {
	const data = await loadDashboard(getDb(), undefined, params.id);
	const job =
		data.jobs.find((j) => j.id === params.id) ??
		// loadDashboard without target returns all jobs; demo fallback handled there.
		data.jobs.find((j) => j.id === params.id);
	if (!job) error(404, 'Job not found');
	const stats =
		data.jobStats[params.id] ??
		(data.mode === 'demo'
			? undefined
			: {
					windowDays: 30,
					runCount: 0,
					successCount: 0,
					failureCount: 0,
					successRate: null,
					avgDurationMs: null,
					maxDurationMs: null
				});
	return {
		mode: data.mode,
		job,
		stats,
		// loadDashboard(jobId) scopes the series to this job (30d daily buckets).
		series: data.series,
		runs: data.runs.filter((r) => r.jobId === params.id),
		machines: data.machines,
		// Next-run preview computed from the cron expression (best effort; 370-day scan cap).
		previews: job.cronExpr ? nextRuns(job.cronExpr, job.timezone, new Date(), 5) : []
	};
};

export const actions: Actions = {
	toggle: async ({ request, params }) => {
		const form = await request.formData();
		const enabled = String(form.get('enabled')) === 'true';
		await setJobEnabled(getDb(), params.id, enabled, { kind: 'session' });
		return { success: true };
	},
	noop: async () => fail(400, { error: 'noop' })
};
