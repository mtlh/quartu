import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	DB_NOT_READY_ERROR,
	createHttpJob,
	getDb,
	loadJobsPage,
	validateHttpJob
} from '#lib/server/db';
import { stringifyValue } from '#lib/text';

export const load: PageServerLoad = async () => {
	return loadJobsPage(getDb(), 'cloud');
};

export const actions: Actions = {
	createHttpJob: async ({ request }) => {
		const db = getDb();
		if (!db) return fail(503, { error: DB_NOT_READY_ERROR });
		const form = await request.formData();
		// Headers: one "Name: value" per line (values are write-only after this).
		const headers: Record<string, string> = {};
		for (const line of stringifyValue(form.get('headers') ?? '').split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			const sep = trimmed.indexOf(':');
			if (sep <= 0)
				return fail(400, { error: `Invalid header line: ${trimmed} (expected "Name: value").` });
			headers[trimmed.slice(0, sep).trim()] = trimmed.slice(sep + 1).trim();
		}
		const timeoutRaw = stringifyValue(form.get('timeout') ?? '').trim();
		const expectedStatusRaw = stringifyValue(form.get('expectedStatus') ?? '').trim();
		const jitterRaw = stringifyValue(form.get('jitter') ?? '').trim();
		const bodyRaw = stringifyValue(form.get('body') ?? '');
		const input = {
			name: stringifyValue(form.get('name') ?? ''),
			url: stringifyValue(form.get('url') ?? ''),
			cronExpr: stringifyValue(form.get('cron') ?? ''),
			timezone: stringifyValue(form.get('timezone') ?? 'UTC'),
			headers,
			...(timeoutRaw ? { timeoutSeconds: Number(timeoutRaw) } : {}),
			expectBodyPrefix: stringifyValue(form.get('expectBodyPrefix') ?? '').trim() || undefined,
			method: stringifyValue(form.get('method') ?? '').trim() || undefined,
			// Body is sent as-is (no trimming); empty means no body.
			body: bodyRaw || undefined,
			...(expectedStatusRaw ? { expectedStatus: Number(expectedStatusRaw) } : {}),
			...(jitterRaw ? { jitterSeconds: jitterRaw } : {})
		};
		const v = validateHttpJob(input);
		if ('error' in v) return fail(400, { error: v.error });
		try {
			const { job, created } = await createHttpJob(db, input, { kind: 'session' });
			return { success: true, name: job.name, created };
		} catch (err) {
			console.error('createHttpJob failed:', err);
			return fail(503, { error: DB_NOT_READY_ERROR });
		}
	}
};
