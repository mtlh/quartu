<script lang="ts">
	import { resolve } from '$app/paths';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { dateTimeAttr, formatDateTime } from '#lib/format';
	import { jobCommandSummary } from '#lib/job-presentation';
	import { scrollAffordance } from '#lib/scroll-affordance';
	import type { Job } from '#lib/types';

	let { jobs, caption = 'Jobs' }: { jobs: Job[]; caption?: string } = $props();
	const hintId = $props.id();
</script>

{#if jobs.length === 0}
	<p class="empty">No jobs here yet.</p>
{:else}
	<div class="table-scroll" use:scrollAffordance>
		<p class="table-scroll-hint" id={hintId}>Scroll sideways to see all columns</p>
		<!-- Scrollable regions must be keyboard-focusable. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="table-wrap" tabindex="0" role="region" aria-label={`${caption} table`}>
			<table class="jobs">
				<!-- Column widths for table-layout: fixed (see app.css). Status
			     keeps ≥14% so its nowrap badge fits at the 58rem minimum. -->
				<colgroup class="cg-jobtable">
					<col />
					<col />
					<col />
					<col />
					<col />
					<col />
				</colgroup>
				<caption class="visually-hidden">{caption}</caption>
				<thead>
					<tr>
						<th scope="col">Job</th>
						<th scope="col">Schedule</th>
						<th scope="col">Machine / source</th>
						<th scope="col">Status</th>
						<th scope="col">Next run</th>
						<th scope="col">Last run</th>
					</tr>
				</thead>
				<tbody>
					{#each jobs as job (job.id)}
						<tr>
							<td>
								<a href={resolve('/jobs/[id]', { id: job.id })}>{job.name}</a>
								<span class="job-command mono">{jobCommandSummary(job)}</span>
							</td>
							<td class="mono">
								<span class="job-cron">
									{job.cronExpr ?? job.nativeSchedule ?? '—'}
									{#if job.cronExpr}<span class="tz">{job.timezone}</span>{/if}
									{#if job.jitterSeconds > 0}<span class="tz">
											jitter ≤{job.jitterSeconds}s
										</span>{/if}
								</span>
							</td>
							<td>
								{job.machineName ?? '—'}<br />
								<span class="muted">{job.source}</span>
							</td>
							<td>
								<StatusBadge
									enabled={job.enabled}
									status={job.lastStatus}
									code={job.lastStatusCode}
								/>
							</td>
							<td>
								{#if job.enabled}
									<time datetime={dateTimeAttr(job.nextRunAt)}>
										{formatDateTime(job.nextRunAt)}
									</time>
								{:else}
									—
								{/if}
							</td>
							<td>
								<time datetime={dateTimeAttr(job.lastRunAt)}>{formatDateTime(job.lastRunAt)}</time>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</div>
{/if}
