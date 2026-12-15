import type { Job, Machine, Run } from './types';

/** Shown until a D1 database is bound + migrated and a machine syncs. */
export const demoMachines: Machine[] = [
	{
		id: 'demo-machine-1',
		name: 'windows-pc (demo)',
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
		name: 'nightly-backup',
		target: 'local',
		machineId: 'demo-machine-1',
		machineName: 'windows-pc (demo)',
		source: 'quartu',
		nativeId: '\\Quartu\\nightly-backup',
		cronExpr: '0 3 * * *',
		timezone: 'Europe/London',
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
		createdAt: created,
		updatedAt: created
	},
	{
		id: 'demo-2',
		name: 'inbox-triage-reminder',
		target: 'local',
		machineId: 'demo-machine-1',
		machineName: 'windows-pc (demo)',
		source: 'imported',
		nativeId: '\\Microsoft\\Office\\DemoReminder',
		cronExpr: '0 9 * * 1-5',
		timezone: 'Europe/London',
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
		createdAt: created,
		updatedAt: created
	},
	{
		id: 'demo-3',
		name: 'old-export (disabled import)',
		target: 'local',
		machineId: 'demo-machine-1',
		machineName: 'windows-pc (demo)',
		source: 'imported',
		nativeId: '\\Legacy\\old-export',
		cronExpr: null,
		timezone: 'Europe/London',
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
		createdAt: created,
		updatedAt: created
	}
];

export const demoRuns: Run[] = [
	{
		id: 'demo-run-1',
		jobId: 'demo-2',
		jobName: 'inbox-triage-reminder',
		startedAt: iso(-60 * 20),
		finishedAt: iso(-60 * 20 + 1),
		exitCode: 1,
		trigger: 'scheduled',
		stdout: '',
		stderr: ''
	},
	{
		id: 'demo-run-2',
		jobId: 'demo-1',
		jobName: 'nightly-backup',
		startedAt: iso(-180),
		finishedAt: iso(-164),
		exitCode: 0,
		trigger: 'scheduled',
		stdout: '',
		stderr: ''
	}
];
