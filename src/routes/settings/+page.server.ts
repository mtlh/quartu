import { cloudflareEnv } from '#lib/server/platform';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb, listTokens, createToken } from '#lib/server/db';
import { OWNER_COOKIE, SESSION_COOKIE, ownerToken } from '#lib/server/auth';
import { deleteSession } from '#lib/server/sessions';

export const load: PageServerLoad = async () => {
	const db = getDb();
	const ownerConfigured = ownerToken(cloudflareEnv()) !== null;
	if (!db)
		return { mode: 'demo' as const, tokens: [], machines: [], ownerConfigured, createdToken: null };
	try {
		const { loadDashboard } = await import('#lib/server/db');
		const data = await loadDashboard(db);
		return {
			mode: data.mode,
			tokens: await listTokens(db),
			machines: data.machines,
			ownerConfigured,
			createdToken: null
		};
	} catch {
		return { mode: 'demo' as const, tokens: [], machines: [], ownerConfigured, createdToken: null };
	}
};

export const actions: Actions = {
	createToken: async ({ request }) => {
		const db = getDb();
		if (!db)
			return fail(503, {
				error: 'Database not configured — bind D1 first (see docs/quartu-plan.md).'
			});
		const form = await request.formData();
		const label = String(form.get('label') ?? 'machine').slice(0, 80) || 'machine';
		const machineIdRaw = String(form.get('machineId') ?? '');
		const token = await createToken(db, label, machineIdRaw ? machineIdRaw : null);
		return { success: true, token, label };
	},
	logout: async ({ cookies }) => {
		await deleteSession(getDb(), cookies.get(SESSION_COOKIE));
		cookies.delete(SESSION_COOKIE, { path: '/' });
		cookies.delete(OWNER_COOKIE, { path: '/' });
		redirect(303, '/login');
	}
};
