import { hashToken, randomHex, SESSION_MAX_AGE } from './auth';
import type { Db } from './db';
import { withSpan } from '#lib/telemetry';

export async function createSession(
	db: NonNullable<Db>,
	label: string,
	authMethod: string
): Promise<string> {
	return withSpan(
		'quartu.session.create',
		{ 'quartu.component': 'auth', 'quartu.operation': 'create_session' },
		async () => {
			const raw = randomHex(32);
			const now = new Date();
			const expires = new Date(now.getTime() + SESSION_MAX_AGE * 1000);
			await db
				.prepare(
					'INSERT INTO sessions (id_hash, label, auth_method, created_at, expires_at) VALUES (?, ?, ?, ?, ?)'
				)
				.bind(hashToken(raw), label, authMethod, now.toISOString(), expires.toISOString())
				.run();
			return raw;
		}
	);
}

export async function verifySession(db: Db, raw: string | undefined): Promise<boolean> {
	if (!db || !raw) return false;
	return withSpan(
		'quartu.session.verify',
		{ 'quartu.component': 'auth', 'quartu.operation': 'verify_session' },
		async () => {
			try {
				const row = await db
					.prepare('SELECT expires_at FROM sessions WHERE id_hash = ?')
					.bind(hashToken(raw))
					.first<{ expires_at: string }>();
				if (!row) return false;
				if (new Date(row.expires_at).getTime() <= Date.now()) {
					await deleteSession(db, raw);
					return false;
				}
				return true;
			} catch (err) {
				console.error('verifySession failed:', err);
				return false;
			}
		}
	);
}

export async function deleteSession(db: Db, raw: string | undefined): Promise<void> {
	if (!db || !raw) return;
	try {
		await db.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(hashToken(raw)).run();
	} catch (err) {
		console.error('deleteSession failed:', err);
	}
}
