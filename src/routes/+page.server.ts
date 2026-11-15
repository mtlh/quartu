import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ fetch }) => {
	const response = await fetch('/api/hello');
	const { message } = (await response.json()) as { message: string };

	return { message };
};
