import type { PageServerLoad } from './$types';
import { getDb, loadRunsPage } from '#lib/server/db';

export const load: PageServerLoad = async () => {
	return loadRunsPage(getDb());
};
