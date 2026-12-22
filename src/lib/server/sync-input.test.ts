import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	validateCloudSyncRequest,
	validateRunReport,
	validateSyncJob,
	validateSyncRequest
} from './sync-input.ts';

const baseJob = {
	nativeId: '\\Quartu\\backup',
	name: 'Backup',
	cronExpr: '0 3 * * *',
	timezone: 'UTC',
	commandFingerprint: 'a'.repeat(64),
	enabled: true
};

describe('validateSyncJob', () => {
	it('accepts a normal local-sync job', () => {
		assert.equal(validateSyncJob(baseJob, 0), null);
		assert.equal(
			validateSyncJob(
				{ nativeId: 'n', name: 'n', cronExpr: null, timezone: null, lastStatus: null },
				2
			),
			null
		);
	});

	it('accepts valid jitterSeconds and rejects invalid values', () => {
		assert.equal(validateSyncJob({ ...baseJob, jitterSeconds: 30 }, 0), null);
		assert.equal(validateSyncJob({ ...baseJob, jitterSeconds: null }, 0), null);
		assert.match(
			validateSyncJob({ ...baseJob, jitterSeconds: 301 }, 0) ?? '',
			/jitterSeconds must be a whole number/
		);
		assert.match(
			validateSyncJob({ ...baseJob, jitterSeconds: '30' }, 0) ?? '',
			/jitterSeconds must be a whole number/
		);
	});

	it('rejects wrong types with a field-specific message', () => {
		assert.equal(
			validateSyncJob({ ...baseJob, commandFingerprint: {} }, 1),
			'jobs[1].commandFingerprint must be a string or null.'
		);
		assert.equal(
			validateSyncJob({ ...baseJob, nativeId: 123 }, 0),
			'jobs[0].nativeId must be a non-empty string.'
		);
		assert.equal(
			validateSyncJob({ ...baseJob, name: '' }, 0),
			'jobs[0].name must be a non-empty string.'
		);
		assert.equal(
			validateSyncJob({ ...baseJob, timezone: 5 }, 0),
			'jobs[0].timezone must be a string or null.'
		);
		assert.equal(
			validateSyncJob({ ...baseJob, enabled: 'yes' }, 0),
			'jobs[0].enabled must be a boolean.'
		);
		assert.equal(validateSyncJob(null, 0), 'jobs[0] must be an object.');
	});
});

describe('validateSyncRequest', () => {
	const machine = { name: 'my-pc', os: 'win32', cliVersion: '0.2.0' };

	it('accepts a valid sync payload', () => {
		assert.equal(validateSyncRequest({ machine, jobs: [baseJob] }), null);
	});

	it('rejects malformed machine and jobs shapes', () => {
		assert.equal(validateSyncRequest(null), 'JSON body required.');
		assert.equal(validateSyncRequest({ jobs: [] }), 'machine object is required.');
		assert.equal(
			validateSyncRequest({ machine: { name: '' }, jobs: [] }),
			'machine.name must be a non-empty string.'
		);
		assert.equal(
			validateSyncRequest({ machine: { ...machine, os: 1 }, jobs: [] }),
			'machine.os must be a string.'
		);
		assert.equal(validateSyncRequest({ machine }), 'jobs[] is required.');
		assert.equal(
			validateSyncRequest({ machine, jobs: [{ ...baseJob, commandFingerprint: {} }] }),
			'jobs[0].commandFingerprint must be a string or null.'
		);
	});
});

describe('validateCloudSyncRequest', () => {
	const cloudJob = { nativeId: 'worker:0', name: 'worker', cronExpr: '* * * * *' };

	it('requires a non-empty jobs array with strings', () => {
		assert.equal(validateCloudSyncRequest({ jobs: [] }), 'jobs[] must be non-empty.');
		assert.equal(validateCloudSyncRequest({}), 'jobs[] must be non-empty.');
		assert.equal(validateCloudSyncRequest({ jobs: [cloudJob] }), null);
		assert.equal(
			validateCloudSyncRequest({ jobs: [{ ...cloudJob, cronExpr: null }] }),
			'jobs[0].cronExpr must be a non-empty string.'
		);
		assert.equal(
			validateCloudSyncRequest({ jobs: [{ ...cloudJob, nextRunAt: 42 }] }),
			'jobs[0].nextRunAt must be a string or null.'
		);
	});
});

describe('validateRunReport', () => {
	it('accepts a valid run report and rejects malformed fields', () => {
		assert.equal(validateRunReport({ nativeId: 'n', exitCode: 0 }), null);
		assert.equal(
			validateRunReport({ nativeId: 'n', exitCode: 0, startedAt: '2026-12-18T00:00:00.000Z' }),
			null
		);
		assert.equal(validateRunReport(null), 'JSON body required.');
		assert.equal(validateRunReport({ exitCode: 0 }), 'nativeId must be a non-empty string.');
		assert.equal(
			validateRunReport({ nativeId: 'n', exitCode: '0' }),
			'numeric exitCode is required.'
		);
		assert.equal(
			validateRunReport({ nativeId: 'n', exitCode: 0, startedAt: 5 }),
			'startedAt must be a string.'
		);
	});
});
