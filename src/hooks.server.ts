import { cloudflareEnv } from '#lib/server/platform';
import type { Handle } from '@sveltejs/kit/hooks';
import { redirect } from '@sveltejs/kit';
import {
	OWNER_COOKIE,
	SESSION_COOKIE,
	githubConfig,
	isOwnerAuthed,
	ownerToken
} from '#lib/server/auth';
import { getDb } from '#lib/server/platform';
import { verifySession } from '#lib/server/sessions';

const securityHeaders = {
	'X-Content-Type-Options': 'nosniff',
	'X-Frame-Options': 'DENY',
	'Referrer-Policy': 'strict-origin-when-cross-origin',
	'Permissions-Policy':
		'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), usb=()',
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Resource-Policy': 'same-origin'
};

export const handle: Handle = async ({ event, resolve }) => {
	const env = cloudflareEnv();
	const path = event.url.pathname;
	const isApi = path.startsWith('/api/');
	const github = githubConfig(env);

	// Fail closed: a DB-bound deployment with no way to sign in must not
	// serve the control plane open. Local dev opts in via QUARTU_ALLOW_OPEN=1.
	if (!isApi && env.DB && !ownerToken(env) && !github && env.QUARTU_ALLOW_OPEN !== '1') {
		return new Response(
			'Quartu is not configured: set QUARTU_OWNER_TOKEN or GitHub OAuth env vars (or QUARTU_ALLOW_OPEN=1 for local demo).',
			{ status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } }
		);
	}

	const authed =
		isOwnerAuthed(event.cookies.get(OWNER_COOKIE), env) ||
		(await verifySession(getDb(), event.cookies.get(SESSION_COOKIE)));
	event.locals.ownerAuthed = authed;

	const isPublic =
		path === '/login' || path.startsWith('/auth/') || isApi || path.startsWith('/_app/');
	if (ownerToken(env) && !authed && !isPublic) {
		redirect(303, `/login?next=${encodeURIComponent(path)}`);
	}

	const response = await resolve(event);

	for (const [name, value] of Object.entries(securityHeaders)) {
		response.headers.set(name, value);
	}

	// HSTS is only meaningful (and only honored by browsers) over HTTPS.
	if (event.url.protocol === 'https:') {
		response.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
	}

	return response;
};
