import type { PageServerLoad } from './$types';
import { getDb, loadDashboard } from '#lib/server/db';

export const load: PageServerLoad = async () => {
	const data = await loadDashboard(getDb());
	return { mode: data.mode, runs: data.runs };
};
