import type { PageServerLoad } from './$types';
import { getDb, loadJobsPage } from '#lib/server/db';

export const load: PageServerLoad = async () => {
	return loadJobsPage(getDb(), 'local');
};
