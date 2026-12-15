import { createHash } from 'node:crypto';

/** Cookies / env key for the single owner session. */
export const OWNER_COOKIE = 'quartu_owner';

export function ownerToken(env: { QUARTU_OWNER_TOKEN?: string } | undefined): string | null {
	const t = env?.QUARTU_OWNER_TOKEN?.trim();
	return t ? t : null;
}

export function isOwnerAuthed(
	cookieValue: string | undefined,
	env: { QUARTU_OWNER_TOKEN?: string } | undefined
): boolean {
	const expected = ownerToken(env);
	if (!expected) return true; // dev/demo mode: no token configured → open, banner shown
	if (!cookieValue) return false;
	return safeEqual(hashToken(cookieValue), hashToken(expected));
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

export function newToken(prefix = 'qt'): string {
	const bytes = crypto.getRandomValues(new Uint8Array(24));
	const body = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
	return `${prefix}_${body}`;
}

export function bearerToken(request: Request): string | null {
	const h = request.headers.get('authorization') ?? '';
	const [scheme, ...rest] = h.split(' ');
	if (scheme?.toLowerCase() !== 'bearer') return null;
	const token = rest.join(' ').trim();
	return token ? token : null;
}
