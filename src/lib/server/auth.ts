import { createHash } from 'node:crypto';

/** Opaque session cookie (raw ID in cookie, SHA-256 hash in DB). */
export const SESSION_COOKIE = 'quartu_session';
export const OAUTH_STATE_COOKIE = 'quartu_oauth_state';
export const OAUTH_NEXT_COOKIE = 'quartu_oauth_next';
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30;

export interface GithubConfig {
	clientId: string;
	clientSecret: string;
	allowedUsers: string[];
}

export function githubConfig(
	env:
		| {
				QUARTU_GITHUB_CLIENT_ID?: string;
				QUARTU_GITHUB_CLIENT_SECRET?: string;
				QUARTU_ALLOWED_GITHUB_USERS?: string;
		  }
		| undefined
): GithubConfig | null {
	const clientId = env?.QUARTU_GITHUB_CLIENT_ID?.trim();
	const clientSecret = env?.QUARTU_GITHUB_CLIENT_SECRET?.trim();
	if (!clientId || !clientSecret) return null;
	const allowedUsers = (env?.QUARTU_ALLOWED_GITHUB_USERS ?? '')
		.split(',')
		.map((s) => s.trim().toLowerCase())
		.filter(Boolean);
	return { clientId, clientSecret, allowedUsers };
}

/** Only same-site absolute paths are valid post-login targets (no //evil.com). */
export function safeNext(next: string | null | undefined): string {
	if (!next || next === '/') return '/';
	const second = next[1];
	return next.startsWith('/') && second !== '/' && second !== '\\' ? next : '/';
}

export function hashToken(token: string): string {
	return createHash('sha256').update(token).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
	return diff === 0;
}

/** Lowercase hex encoding of `bytes` cryptographically random bytes. */
export function randomHex(bytes: number): string {
	return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
		b.toString(16).padStart(2, '0')
	).join('');
}

export function newToken(prefix = 'qt'): string {
	return `${prefix}_${randomHex(24)}`;
}

export function bearerToken(request: Request): string | null {
	const h = request.headers.get('authorization') ?? '';
	const [scheme, ...rest] = h.split(' ');
	if (scheme?.toLowerCase() !== 'bearer') return null;
	const token = rest.join(' ').trim();
	return token ? token : null;
}
