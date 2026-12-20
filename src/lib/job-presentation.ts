import type { Job } from './types';

/**
 * Context-aware copy for a job's command/URL in tables and the job-detail
 * panel. Local commands are genuinely withheld from Quartu, whereas Cloudflare
 * cron triggers have no command at all — they run in the cloud Worker.
 */

export const LOCAL_COMMAND_WITHHELD = 'command withheld — local only';
export const CLOUD_CRON_NO_COMMAND = 'Cloudflare Cron Trigger · no command';
const CLOUD_MANAGED_NO_COMMAND = 'cloud-managed · no command';
const LOCAL_COMMAND_WITHHELD_DETAIL = 'Withheld — local commands are never synced to Quartu';
const CLOUD_CRON_DETAIL = 'Cloudflare Cron Trigger — managed by the cloud Worker, no command';
const CLOUD_MANAGED_DETAIL = 'Cloud-managed job — no command';

type JobCommandFields = Pick<
	Job,
	| 'target'
	| 'source'
	| 'method'
	| 'url'
	| 'command'
	| 'commandFingerprint'
	| 'bodySet'
	| 'machineName'
>;

/** Cloud jobs with no URL/command/fingerprint are scheduler-native triggers. */
const isCloudTrigger = (job: JobCommandFields): boolean =>
	job.target === 'cloud' && !job.url && !job.command && !job.commandFingerprint;

/** Compact description shown under the job name in JobTable. */
export function jobCommandSummary(job: JobCommandFields): string {
	if (job.target === 'http') {
		return job.url
			? `${job.method} ${job.url}${job.bodySet ? ' · body set' : ''}`
			: `${job.method} · no URL`;
	}
	if (job.url) return job.url;
	if (job.command) return job.command;
	if (job.commandFingerprint) {
		return `command withheld · sha256:${job.commandFingerprint.slice(0, 8)}…`;
	}
	if (isCloudTrigger(job)) {
		return job.source === 'cloudflare' ? CLOUD_CRON_NO_COMMAND : CLOUD_MANAGED_NO_COMMAND;
	}
	return LOCAL_COMMAND_WITHHELD;
}

/** Field label for the command/URL in the job-detail definition list. */
export function jobCommandLabel(job: JobCommandFields): string {
	if (job.target === 'http') return 'URL';
	if (isCloudTrigger(job)) return 'Trigger';
	return 'Command';
}

/** Full value for the command/URL in the job-detail definition list. */
export function jobCommandDetail(job: JobCommandFields): string {
	if (job.target === 'http') return job.url ?? '—';
	if (job.url) return job.url;
	if (job.command) return job.command;
	if (job.commandFingerprint) {
		return `withheld on ${job.machineName ?? 'your machine'} · sha256:${job.commandFingerprint.slice(0, 8)}… (fingerprint only — the command itself never leaves that machine)`;
	}
	if (isCloudTrigger(job)) {
		return job.source === 'cloudflare' ? CLOUD_CRON_DETAIL : CLOUD_MANAGED_DETAIL;
	}
	return LOCAL_COMMAND_WITHHELD_DETAIL;
}
