import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	CLOUD_CRON_NO_COMMAND,
	LOCAL_COMMAND_WITHHELD,
	jobCommandDetail,
	jobCommandLabel,
	jobCommandSummary
} from './job-presentation.ts';
import type { Job } from './types';

function makeJob(overrides: Partial<Job> = {}): Job {
	return {
		id: 'job-1',
		name: 'sample',
		target: 'local',
		machineId: 'machine-1',
		machineName: 'windows-pc',
		source: 'quartu',
		nativeId: null,
		cronExpr: '0 3 * * *',
		timezone: 'UTC',
		command: '',
		commandFingerprint: null,
		url: null,
		cwd: null,
		nativeSchedule: null,
		enabled: true,
		tags: [],
		lastRunAt: null,
		nextRunAt: null,
		lastStatus: null,
		lastStatusCode: null,
		headers: {},
		timeoutMs: 60_000,
		expectBodyPrefix: null,
		method: 'GET',
		body: null,
		bodySet: false,
		expectedStatus: null,
		jitterSeconds: 0,
		createdAt: '2026-01-01T00:00:00.000Z',
		updatedAt: '2026-01-01T00:00:00.000Z',
		...overrides
	};
}

describe('job command presentation', () => {
	it('keeps local withheld copy for local jobs', () => {
		const bare = makeJob();
		assert.equal(jobCommandSummary(bare), LOCAL_COMMAND_WITHHELD);
		assert.equal(jobCommandLabel(bare), 'Command');
		assert.equal(jobCommandDetail(bare), 'Withheld — local commands are never synced to Quartu');

		const fingerprint = makeJob({
			commandFingerprint: 'f39cea0180f2a7188730db418207a0ca9e18df75008185fb7c1b9696a07df4a2'
		});
		assert.equal(jobCommandSummary(fingerprint), 'command withheld · sha256:f39cea01…');
		assert.equal(jobCommandLabel(fingerprint), 'Command');
		assert.match(jobCommandDetail(fingerprint), /^withheld on windows-pc · sha256:f39cea01…/);
	});

	it('labels HTTP jobs as URL and keeps the method/body summary', () => {
		const http = makeJob({
			target: 'http',
			method: 'POST',
			url: 'https://example.com/healthz',
			bodySet: true,
			source: 'manual',
			machineId: null,
			machineName: null
		});
		assert.equal(jobCommandSummary(http), 'POST https://example.com/healthz · body set');
		assert.equal(jobCommandLabel(http), 'URL');
		assert.equal(jobCommandDetail(http), 'https://example.com/healthz');
	});

	it('describes Cloudflare cron triggers without withheld or local wording', () => {
		const cron = makeJob({
			target: 'cloud',
			source: 'cloudflare',
			machineId: null,
			machineName: null,
			nativeId: 'quartu:* * * * *'
		});
		assert.equal(jobCommandSummary(cron), CLOUD_CRON_NO_COMMAND);
		assert.equal(jobCommandLabel(cron), 'Trigger');
		assert.equal(
			jobCommandDetail(cron),
			'Cloudflare Cron Trigger — managed by the cloud Worker, no command'
		);
		assert.doesNotMatch(jobCommandSummary(cron), /withheld|local/i);
		assert.doesNotMatch(jobCommandDetail(cron), /withheld|local/i);
	});

	it('describes other cloud jobs with no command generically', () => {
		const cloud = makeJob({
			target: 'cloud',
			source: 'imported',
			machineId: null,
			machineName: null
		});
		assert.equal(jobCommandSummary(cloud), 'cloud-managed · no command');
		assert.equal(jobCommandLabel(cloud), 'Trigger');
		assert.equal(jobCommandDetail(cloud), 'Cloud-managed job — no command');
	});
});
