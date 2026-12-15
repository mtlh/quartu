import { cloudflareEnv, getDb } from '#lib/server/platform';
import { SESSION_COOKIE, githubConfig } from '#lib/server/auth';
import { verifySession } from '#lib/server/sessions';
import type { PageServerLoad } from './$types';

// `/` is the public home screen; `/overview` is the signed-in dashboard.
// This load mirrors login's: it may look up the session so the call to
// action can adapt, but never redirects — signed-out visitors get the
// sign-in button, signed-in visitors get a link into the dashboard.
export const load: PageServerLoad = async ({ cookies }) => {
	const env = cloudflareEnv();
	const allowOpen = env.QUARTU_ALLOW_OPEN === '1';
	const authed = allowOpen || (await verifySession(getDb(), cookies.get(SESSION_COOKIE)));
	return {
		authed,
		allowOpen,
		githubConfigured: githubConfig(env) !== null
	};
};
