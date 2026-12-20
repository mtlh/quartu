import type { PageServerLoad } from './$types';
import { getDb, loadDashboard } from '#lib/server/db';

export const load: PageServerLoad = async () => {
	const data = await loadDashboard(getDb());
	const local = data.jobs.filter((j) => j.target === 'local').length;
	const cloud = data.jobs.filter((j) => j.target !== 'local').length;
	const failed = data.jobs.filter((j) => j.enabled && j.lastStatus === 'failed');
	const upcoming = data.jobs
		.filter((j) => j.enabled && j.nextRunAt)
		.sort((a, b) => String(a.nextRunAt).localeCompare(String(b.nextRunAt)))
		.slice(0, 8);
	const onlineMachines = data.machines.filter((m) => m.online).length;
	return {
		mode: data.mode,
		counts: { local, cloud, failed: failed.length, onlineMachines },
		machines: data.machines,
		overviewStats: data.overviewStats,
		series: data.series,
		runs: data.runs,
		failed,
		upcoming
	};
};
