import { cloudflareEnv, getDb } from '#lib/server/platform';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	OWNER_COOKIE,
	SESSION_COOKIE,
	SESSION_MAX_AGE,
	githubConfig,
	isOwnerAuthed,
	ownerToken,
	safeNext
} from '#lib/server/auth';
import { verifySession, createSession } from '#lib/server/sessions';

const ERROR_MESSAGES: Record<string, string> = {
	github_state: 'GitHub sign-in failed (state mismatch) — please try again.',
	github_token: 'GitHub sign-in failed while exchanging the code — please try again.',
	github_user: 'GitHub sign-in failed while reading your profile — please try again.',
	github_not_configured: 'GitHub sign-in is not configured on this instance.',
	not_allowed: 'That GitHub account is not allowed to sign in here.',
	no_database: 'Sign-in requires the database, which is not configured.'
};

export const load: PageServerLoad = async ({ cookies, url }) => {
	const env = cloudflareEnv();
	const next = safeNext(url.searchParams.get('next'));
	const errorCode = url.searchParams.get('error') ?? '';
	const alreadyAuthed =
		isOwnerAuthed(cookies.get(OWNER_COOKIE), env) ||
		(await verifySession(getDb(), cookies.get(SESSION_COOKIE)));
	if (!ownerToken(env) || alreadyAuthed) {
		redirect(303, next);
	}
	return {
		next,
		githubConfigured: githubConfig(env) !== null,
		error: errorCode ? (ERROR_MESSAGES[errorCode] ?? 'Sign-in failed.') : null
	};
};

export const actions: Actions = {
	default: async ({ request, cookies }) => {
		const env = cloudflareEnv();
		const expected = ownerToken(env);
		if (!expected) redirect(303, '/');
		const form = await request.formData();
		const token = String(form.get('token') ?? '');
		const next = safeNext(String(form.get('next') ?? '/'));
		if (!isOwnerAuthed(token, env) || token !== expected) {
			return fail(401, { error: 'That token is not correct.' });
		}
		// Prefer a revocable hashed session; fall back to the legacy cookie when no DB.
		// NOTE: redirect() throws — keep it outside try/catch.
		const db = getDb();
		if (db) {
			let sessionId: string | null = null;
			try {
				sessionId = await createSession(db, 'owner-token', 'owner-token');
			} catch (err) {
				console.error('createSession failed, using legacy cookie:', err);
			}
			if (sessionId) {
				cookies.set(SESSION_COOKIE, sessionId, {
					path: '/',
					httpOnly: true,
					sameSite: 'strict',
					secure: true,
					maxAge: SESSION_MAX_AGE
				});
				redirect(303, next);
			}
		}
		cookies.set(OWNER_COOKIE, token, {
			path: '/',
			httpOnly: true,
			sameSite: 'strict',
			secure: true,
			maxAge: SESSION_MAX_AGE
		});
		redirect(303, next);
	}
};
