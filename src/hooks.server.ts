import { cloudflareEnv } from '#lib/server/platform';
import type { Handle } from '@sveltejs/kit/hooks';
import { redirect } from '@sveltejs/kit';
import { SESSION_COOKIE, githubConfig } from '#lib/server/auth';
import { getDb } from '#lib/server/platform';
import { verifySession } from '#lib/server/sessions';
import { traceRequest } from '#lib/server/telemetry';

const securityHeaders = {
	'X-Content-Type-Options': 'nosniff',
	'X-Frame-Options': 'DENY',
	'Referrer-Policy': 'strict-origin-when-cross-origin',
	'Permissions-Policy':
		'accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), usb=()',
	'Cross-Origin-Opener-Policy': 'same-origin',
	'Cross-Origin-Resource-Policy': 'same-origin'
};

const handleRequest: Handle = async ({ event, resolve }) => {
	const env = cloudflareEnv();
	const path = event.url.pathname;
	const isApi = path.startsWith('/api/');
	const github = githubConfig(env);

	// Fail closed: a DB-bound deployment with no sign-in configured must not
	// serve the control plane open. Local dev opts in via QUARTU_ALLOW_OPEN=1.
	const allowOpen = env.QUARTU_ALLOW_OPEN === '1';
	if (!isApi && env.DB && !github && !allowOpen) {
		return new Response(
			'Quartu is not configured: set the GitHub OAuth env vars (or QUARTU_ALLOW_OPEN=1 for local demo).',
			{ status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } }
		);
	}

	const isPublic =
		path === '/' ||
		path === '/login' ||
		path.startsWith('/auth/') ||
		path.startsWith('/.well-known/') ||
		isApi ||
		path.startsWith('/_app/');

	// Public paths skip the session lookup entirely: / and /login verify
	// the session themselves (in their loads), /auth and /api have their own auth, and
	// /_app assets are static. This also removes a duplicate session query
	// from every login page load. locals.ownerAuthed has no readers today;
	// it is set to false for public paths (allowOpen still counts as authed).
	const authed =
		allowOpen ||
		(isPublic ? false : await verifySession(getDb(), event.cookies.get(SESSION_COOKIE)));
	event.locals.ownerAuthed = authed;
	if (!authed && !isPublic) {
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

export const handle: Handle = ({ event, resolve }) =>
	traceRequest(event, () => handleRequest({ event, resolve }));
