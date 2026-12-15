import type { PageServerLoad } from './$types';
import { getDb, loadDashboard } from '#lib/server/db';

export const load: PageServerLoad = async () => {
	return loadDashboard(getDb(), 'local');
};
