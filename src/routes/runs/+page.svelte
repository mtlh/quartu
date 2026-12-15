<script lang="ts">
	import { resolve } from '$app/paths';
	import DemoBanner from '#lib/components/DemoBanner.svelte';
	import { dateTimeAttr, formatDateTime, formatDurationMs } from '#lib/format';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Quartu — runs</title>
</svelte:head>

<h1 class="page-title">Runs</h1>
<p class="subtitle">Latest recorded executions across local and cloud jobs.</p>

<DemoBanner mode={data.mode} />

<section class="card card--table" aria-label="Runs">
	{#if data.runs.length === 0}
		<p class="empty">No runs yet.</p>
	{:else}
		<!-- Scrollable regions must be keyboard-focusable. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="table-wrap" tabindex="0" role="region" aria-label="Runs">
			<table class="jobs">
				<caption class="visually-hidden">Latest runs</caption>
				<thead>
					<tr>
						<th scope="col">Job</th>
						<th scope="col">Started</th>
						<th scope="col">Exit</th>
						<th scope="col">Duration</th>
						<th scope="col">Trigger</th>
					</tr>
				</thead>
				<tbody>
					{#each data.runs as run (run.id)}
						<tr>
							<td>
								<a href={resolve('/jobs/[id]', { id: run.jobId })}>{run.jobName || run.jobId}</a>
							</td>
							<td>
								<time datetime={dateTimeAttr(run.startedAt)}>{formatDateTime(run.startedAt)}</time>
							</td>
							<td>
								{#if run.exitCode === 0}<span class="badge ok">exit 0</span>
								{:else if run.exitCode !== null}<span class="badge failed">
										exit {run.exitCode}
									</span>
								{:else}—{/if}
							</td>
							<td class="mono">{formatDurationMs(run.durationMs)}</td>
							<td>{run.trigger}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</section>
