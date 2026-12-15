<script lang="ts">
	import { resolve } from '$app/paths';
	import type { Job } from '#lib/types';

	let { jobs }: { jobs: Job[] } = $props();

	function fmt(d: string | null): string {
		if (!d) return '—';
		const date = new Date(d);
		return Number.isNaN(date.getTime()) ? d : date.toLocaleString();
	}
</script>

{#if jobs.length === 0}
	<p class="empty">No jobs here yet.</p>
{:else}
	<table class="jobs">
		<thead>
			<tr>
				<th>Job</th>
				<th>Schedule</th>
				<th>Machine / source</th>
				<th>Status</th>
				<th>Next run</th>
				<th>Last run</th>
			</tr>
		</thead>
		<tbody>
			{#each jobs as job (job.id)}
				<tr>
					<td>
						<a href={resolve('/jobs/[id]', { id: job.id })}>{job.name}</a><br />
						<span class="mono muted">
							{job.url ??
								(job.command
									? job.command
									: job.commandFingerprint
										? `command withheld · sha256:${job.commandFingerprint.slice(0, 8)}…`
										: 'command withheld — local only')}
						</span>
					</td>
					<td class="mono">
						{job.cronExpr ?? job.nativeSchedule ?? '—'}
						{#if job.cronExpr}<br /><span class="muted">{job.timezone}</span>{/if}
					</td>
					<td>
						{job.machineName ?? '—'}<br /><span class="badge">{job.source}</span>
					</td>
					<td>
						{#if !job.enabled}
							<span class="badge off">disabled</span>
						{:else if job.lastStatus === 'failed'}
							<span class="badge failed">failed</span>
						{:else if job.lastStatus === 'ok'}
							<span class="badge ok">ok</span>
						{:else}
							<span class="badge">unknown</span>
						{/if}
					</td>
					<td>{job.enabled ? fmt(job.nextRunAt) : '—'}</td>
					<td>{fmt(job.lastRunAt)}</td>
				</tr>
			{/each}
		</tbody>
	</table>
{/if}
