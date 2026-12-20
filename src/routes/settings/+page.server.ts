import { cloudflareEnv } from '#lib/server/platform';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	DB_NOT_READY_ERROR,
	getDb,
	listAuditEvents,
	listMachines,
	listTokens,
	createToken
} from '#lib/server/db';
import { SESSION_COOKIE, githubConfig } from '#lib/server/auth';
import { deleteSession } from '#lib/server/sessions';
import { stringifyValue } from '#lib/text';

export const load: PageServerLoad = async () => {
	const db = getDb();
	const githubConfigured = githubConfig(cloudflareEnv()) !== null;
	if (!db)
		return {
			mode: 'demo' as const,
			tokens: [],
			machines: [],
			auditEvents: [],
			githubConfigured,
			createdToken: null
		};
	try {
		const [tokens, machines, auditEvents] = await Promise.all([
			listTokens(db),
			listMachines(db),
			listAuditEvents(db, 20).catch(() => [])
		]);
		return {
			mode: 'live' as const,
			tokens,
			machines,
			auditEvents,
			githubConfigured,
			createdToken: null
		};
	} catch (err) {
		console.error('settings load failed, falling back to demo data:', err);
		return {
			mode: 'demo' as const,
			tokens: [],
			machines: [],
			auditEvents: [],
			githubConfigured,
			createdToken: null
		};
	}
};

export const actions: Actions = {
	createToken: async ({ request }) => {
		const db = getDb();
		if (!db) return fail(503, { error: DB_NOT_READY_ERROR });
		const form = await request.formData();
		const label = stringifyValue(form.get('label') ?? 'machine').slice(0, 80) || 'machine';
		const machineIdRaw = stringifyValue(form.get('machineId') ?? '');
		try {
			const token = await createToken(db, label, machineIdRaw ? machineIdRaw : null, {
				kind: 'session'
			});
			return { success: true, token, label };
		} catch (err) {
			console.error('createToken failed:', err);
			return fail(503, { error: DB_NOT_READY_ERROR });
		}
	},
	logout: async ({ cookies }) => {
		await deleteSession(getDb(), cookies.get(SESSION_COOKIE));
		cookies.delete(SESSION_COOKIE, { path: '/' });
		redirect(303, '/login');
	}
};
