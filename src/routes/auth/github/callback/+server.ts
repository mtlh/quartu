import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	OAUTH_NEXT_COOKIE,
	OAUTH_STATE_COOKIE,
	SESSION_COOKIE,
	SESSION_MAX_AGE,
	githubConfig,
	safeEqual,
	safeNext
} from '#lib/server/auth';
import { cloudflareEnv, getDb } from '#lib/server/platform';
import { createSession } from '#lib/server/sessions';

export const GET: RequestHandler = async ({ cookies, url }) => {
	const github = githubConfig(cloudflareEnv());
	if (!github) redirect(303, '/login?error=github_not_configured');

	const state = url.searchParams.get('state') ?? '';
	const expectedState = cookies.get(OAUTH_STATE_COOKIE) ?? '';
	const code = url.searchParams.get('code');
	cookies.delete(OAUTH_STATE_COOKIE, { path: '/' });
	const next = safeNext(cookies.get(OAUTH_NEXT_COOKIE));
	cookies.delete(OAUTH_NEXT_COOKIE, { path: '/' });

	if (!code || !state || !expectedState || !safeEqual(state, expectedState)) {
		redirect(303, '/login?error=github_state');
	}

	// Exchange code for an access token (server-to-server, secret never leaves the Worker).
	const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
		method: 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/json' },
		body: JSON.stringify({
			client_id: github.clientId,
			client_secret: github.clientSecret,
			code,
			state
		})
	});
	const tokenJson = (await tokenRes.json().catch(() => null)) as {
		access_token?: string;
		error?: string;
	} | null;
	if (!tokenRes.ok || !tokenJson?.access_token) {
		redirect(303, '/login?error=github_token');
	}
	const accessToken: string = tokenJson.access_token;

	const userRes = await fetch('https://api.github.com/user', {
		headers: {
			authorization: `Bearer ${accessToken}`,
			accept: 'application/vnd.github+json',
			'user-agent': 'quartu'
		}
	});
	const user = (await userRes.json().catch(() => null)) as { login?: string } | null;
	if (!userRes.ok || !user?.login) {
		redirect(303, '/login?error=github_user');
	}
	const loginName: string = user.login;

	const username = loginName.toLowerCase();
	if (github.allowedUsers.length > 0 && !github.allowedUsers.includes(username)) {
		redirect(303, '/login?error=not_allowed');
	}

	const db = getDb();
	if (!db) redirect(303, '/login?error=no_database');

	const sessionId = await createSession(db, loginName, 'github');
	cookies.set(SESSION_COOKIE, sessionId, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: true,
		maxAge: SESSION_MAX_AGE
	});
	redirect(303, next);
};
