import { cloudflareEnv } from '#lib/server/platform';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { OWNER_COOKIE, isOwnerAuthed, ownerToken } from '#lib/server/auth';

export const load: PageServerLoad = async ({ cookies, url }) => {
	const env = cloudflareEnv();
	if (!ownerToken(env) || isOwnerAuthed(cookies.get(OWNER_COOKIE), env)) {
		redirect(303, url.searchParams.get('next') ?? '/');
	}
	return { next: url.searchParams.get('next') ?? '/' };
};

export const actions: Actions = {
	default: async ({ request, cookies }) => {
		const env = cloudflareEnv();
		const expected = ownerToken(env);
		if (!expected) redirect(303, '/');
		const form = await request.formData();
		const token = String(form.get('token') ?? '');
		const next = String(form.get('next') ?? '/');
		if (!isOwnerAuthed(token, env) || token !== expected) {
			return fail(401, { error: 'That token is not correct.' });
		}
		cookies.set(OWNER_COOKIE, token, {
			path: '/',
			httpOnly: true,
			sameSite: 'strict',
			secure: true,
			maxAge: 60 * 60 * 24 * 30
		});
		redirect(303, next.startsWith('/') ? next : '/');
	}
};
