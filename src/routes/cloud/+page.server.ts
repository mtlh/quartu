import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { createHttpJob, getDb, loadDashboard, validateHttpJob } from '#lib/server/db';

export const load: PageServerLoad = async () => {
	return loadDashboard(getDb(), 'cloud');
};

export const actions: Actions = {
	createHttpJob: async ({ request }) => {
		const db = getDb();
		if (!db) return fail(503, { error: 'Database not configured — bind D1 first.' });
		const form = await request.formData();
		// Headers: one "Name: value" per line (values are write-only after this).
		const headers: Record<string, string> = {};
		for (const line of String(form.get('headers') ?? '').split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			const sep = trimmed.indexOf(':');
			if (sep <= 0)
				return fail(400, { error: `Invalid header line: ${trimmed} (expected "Name: value").` });
			headers[trimmed.slice(0, sep).trim()] = trimmed.slice(sep + 1).trim();
		}
		const timeoutRaw = String(form.get('timeout') ?? '').trim();
		const expectedStatusRaw = String(form.get('expectedStatus') ?? '').trim();
		const bodyRaw = String(form.get('body') ?? '');
		const input = {
			name: String(form.get('name') ?? ''),
			url: String(form.get('url') ?? ''),
			cronExpr: String(form.get('cron') ?? ''),
			timezone: String(form.get('timezone') ?? 'UTC'),
			headers,
			...(timeoutRaw ? { timeoutSeconds: Number(timeoutRaw) } : {}),
			expectBodyPrefix: String(form.get('expectBodyPrefix') ?? '').trim() || undefined,
			method: String(form.get('method') ?? '').trim() || undefined,
			// Body is sent as-is (no trimming); empty means no body.
			body: bodyRaw || undefined,
			...(expectedStatusRaw ? { expectedStatus: Number(expectedStatusRaw) } : {})
		};
		const v = validateHttpJob(input);
		if ('error' in v) return fail(400, { error: v.error });
		const { job, created } = await createHttpJob(db, input, { kind: 'session' });
		return { success: true, name: job.name, created };
	}
};
