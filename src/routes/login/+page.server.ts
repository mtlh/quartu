import { cloudflareEnv, getDb } from '#lib/server/platform';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { SESSION_COOKIE, githubConfig, safeNext } from '#lib/server/auth';
import { verifySession } from '#lib/server/sessions';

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
	const allowOpen = env.QUARTU_ALLOW_OPEN === '1';
	const alreadyAuthed = allowOpen || (await verifySession(getDb(), cookies.get(SESSION_COOKIE)));
	if (alreadyAuthed) {
		redirect(303, next);
	}
	return {
		next,
		githubConfigured: githubConfig(env) !== null,
		allowOpen,
		error: errorCode ? (ERROR_MESSAGES[errorCode] ?? 'Sign-in failed.') : null
	};
};
