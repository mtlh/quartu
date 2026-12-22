import { sortRunsNewestFirst } from './run-order.ts';
import type { Job, Machine, Run } from './types';

const DEMO_MACHINE_ID = 'demo-machine-1';
const DEMO_MACHINE_NAME = 'windows-pc (demo)';
const DEMO_BACKUP_JOB = 'nightly-backup';
const DEMO_TIMEZONE = 'Europe/London';

/** Shown until a D1 database is bound + migrated and a machine syncs. */
export const demoMachines: Machine[] = [
	{
		id: DEMO_MACHINE_ID,
		name: DEMO_MACHINE_NAME,
		os: 'win32',
		cliVersion: '0.0.0-demo',
		lastSeenAt: new Date().toISOString(),
		createdAt: new Date().toISOString(),
		online: true
	}
];

const now = Date.now();
const iso = (minsFromNow: number) => new Date(now + minsFromNow * 60_000).toISOString();
const created = iso(-60 * 24 * 30);

export const demoJobs: Job[] = [
	{
		id: 'demo-1',
		name: DEMO_BACKUP_JOB,
		target: 'local',
		machineId: DEMO_MACHINE_ID,
		machineName: DEMO_MACHINE_NAME,
		source: 'quartu',
		nativeId: '\\Quartu\\nightly-backup',
		cronExpr: '0 3 * * *',
		timezone: DEMO_TIMEZONE,
		command: '',
		commandFingerprint: 'f39cea0180f2a7188730db418207a0ca9e18df75008185fb7c1b9696a07df4a2',
		url: null,
		cwd: null,
		nativeSchedule: null,
		enabled: true,
		tags: ['backup'],
		lastRunAt: iso(-180),
		nextRunAt: iso(720),
		lastStatus: 'ok',
		lastStatusCode: null,
		headers: {},
		timeoutMs: 60_000,
		expectBodyPrefix: null,
		method: 'GET',
		body: null,
		bodySet: false,
		expectedStatus: null,
		jitterSeconds: 0,
		createdAt: created,
		updatedAt: created
	},
	{
		id: 'demo-2',
		name: 'inbox-triage-reminder',
		target: 'local',
		machineId: DEMO_MACHINE_ID,
		machineName: DEMO_MACHINE_NAME,
		source: 'imported',
		nativeId: '\\Microsoft\\Office\\DemoReminder',
		cronExpr: '0 9 * * 1-5',
		timezone: DEMO_TIMEZONE,
		command: '',
		commandFingerprint: '94532252bf36d7c18055c1d070afa6b08394925277ae45802d7e97fece4c2aad',
		url: null,
		cwd: null,
		nativeSchedule: 'Weekly Mon-Fri 09:00',
		enabled: true,
		tags: [],
		lastRunAt: iso(-60 * 20),
		nextRunAt: iso(60 * 4),
		lastStatus: 'failed',
		lastStatusCode: null,
		headers: {},
		timeoutMs: 60_000,
		expectBodyPrefix: null,
		method: 'GET',
		body: null,
		bodySet: false,
		expectedStatus: null,
		jitterSeconds: 0,
		createdAt: created,
		updatedAt: created
	},
	{
		id: 'demo-3',
		name: 'old-export (disabled import)',
		target: 'local',
		machineId: DEMO_MACHINE_ID,
		machineName: DEMO_MACHINE_NAME,
		source: 'imported',
		nativeId: '\\Legacy\\old-export',
		cronExpr: null,
		timezone: DEMO_TIMEZONE,
		command: '',
		commandFingerprint: '8b7af1d5208185e41f92593c336cbe6a6eac33645ade388c47cef77f14aef20d',
		url: null,
		cwd: null,
		nativeSchedule: 'Daily 02:00 (disabled in Task Scheduler)',
		enabled: false,
		tags: [],
		lastRunAt: iso(-60 * 24 * 9),
		nextRunAt: null,
		lastStatus: 'ok',
		lastStatusCode: null,
		headers: {},
		timeoutMs: 60_000,
		expectBodyPrefix: null,
		method: 'GET',
		body: null,
		bodySet: false,
		expectedStatus: null,
		jitterSeconds: 0,
		createdAt: created,
		updatedAt: created
	},
	{
		id: 'demo-4',
		name: 'quartu (this worker)',
		target: 'cloud',
		machineId: null,
		machineName: null,
		source: 'cloudflare',
		nativeId: 'quartu:* * * * *',
		cronExpr: '* * * * *',
		timezone: 'UTC',
		command: '',
		commandFingerprint: null,
		url: null,
		cwd: null,
		nativeSchedule: null,
		enabled: true,
		tags: ['phase-4'],
		lastRunAt: null,
		nextRunAt: iso(1),
		lastStatus: 'unknown',
		lastStatusCode: null,
		headers: {},
		timeoutMs: 60_000,
		expectBodyPrefix: null,
		method: 'GET',
		body: null,
		bodySet: false,
		expectedStatus: null,
		jitterSeconds: 0,
		createdAt: created,
		updatedAt: created
	},
	{
		id: 'demo-5',
		name: 'status-ping-example',
		target: 'http',
		machineId: null,
		machineName: null,
		source: 'manual',
		nativeId: null,
		cronExpr: '*/15 * * * *',
		timezone: 'UTC',
		command: '',
		commandFingerprint: null,
		url: 'https://example.com/healthz',
		cwd: null,
		nativeSchedule: null,
		enabled: true,
		tags: ['phase-4'],
		lastRunAt: iso(-15),
		nextRunAt: iso(15),
		lastStatus: 'ok',
		lastStatusCode: 200,
		headers: {},
		timeoutMs: 60_000,
		expectBodyPrefix: null,
		method: 'GET',
		body: null,
		bodySet: false,
		expectedStatus: null,
		jitterSeconds: 0,
		createdAt: created,
		updatedAt: created
	}
];

const runs: Run[] = [
	{
		id: 'demo-run-1',
		jobId: 'demo-2',
		jobName: 'inbox-triage-reminder',
		startedAt: iso(-60 * 20),
		finishedAt: iso(-60 * 20 + 1),
		exitCode: 1,
		trigger: 'scheduled',
		stdout: '',
		stderr: '',
		durationMs: 60_000,
		httpStatusCode: null
	},
	{
		id: 'demo-run-2',
		jobId: 'demo-1',
		jobName: DEMO_BACKUP_JOB,
		startedAt: iso(-180),
		finishedAt: iso(-164),
		exitCode: 0,
		trigger: 'scheduled',
		stdout: '',
		stderr: '',
		durationMs: 16 * 60_000,
		httpStatusCode: null
	}
];

// Two weeks of deterministic daily history so the run-history graphs have a
// visible trend in demo mode (response times drifting up, occasional failure).
for (let i = 0; i < 14; i++) {
	const httpDurationMs = 700 + ((i * 137) % 900);
	const httpStartMins = -((13 - i) * 1440 + 45);
	runs.push({
		id: `demo-run-http-${i}`,
		jobId: 'demo-5',
		jobName: 'status-ping-example',
		startedAt: iso(httpStartMins),
		finishedAt: iso(httpStartMins + httpDurationMs / 60_000),
		exitCode: i === 9 ? 1 : 0,
		trigger: 'scheduled',
		stdout: '',
		stderr: '',
		durationMs: httpDurationMs,
		httpStatusCode: i === 9 ? 500 : 200
	});
	const backupDurationMs = (10 + ((i * 3) % 11)) * 60_000;
	const backupStartMins = -((13 - i) * 1440 + 180);
	runs.push({
		id: `demo-run-backup-${i}`,
		jobId: 'demo-1',
		jobName: DEMO_BACKUP_JOB,
		startedAt: iso(backupStartMins),
		finishedAt: iso(backupStartMins + backupDurationMs / 60_000),
		exitCode: i === 5 ? 1 : 0,
		trigger: 'scheduled',
		stdout: '',
		stderr: '',
		durationMs: backupDurationMs,
		httpStatusCode: null
	});
}

/** Demo runs newest-first, matching the live `ORDER BY started_at DESC` query. */
export const demoRuns: Run[] = sortRunsNewestFirst(runs);
