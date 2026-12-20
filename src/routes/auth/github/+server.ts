import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	OAUTH_NEXT_COOKIE,
	OAUTH_STATE_COOKIE,
	githubConfig,
	loginErrorLocation,
	safeNext
} from '#lib/server/auth';
import { cloudflareEnv } from '#lib/server/platform';

export const GET: RequestHandler = ({ cookies, url }) => {
	const github = githubConfig(cloudflareEnv());
	if (!github) {
		redirect(303, loginErrorLocation('github_not_configured', url.searchParams.get('next')));
	}

	const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
		b.toString(16).padStart(2, '0')
	).join('');
	cookies.set(OAUTH_STATE_COOKIE, state, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: true,
		maxAge: 600
	});
	cookies.set(OAUTH_NEXT_COOKIE, safeNext(url.searchParams.get('next')), {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: true,
		maxAge: 600
	});

	const params = new URLSearchParams({
		client_id: github.clientId,
		state,
		scope: 'read:user'
	});
	// redirect() only accepts same-origin locations; external OAuth
	// redirects must be returned as a manual Response from endpoints.
	return new Response(null, {
		status: 303,
		headers: { location: `https://github.com/login/oauth/authorize?${params.toString()}` }
	});
};
