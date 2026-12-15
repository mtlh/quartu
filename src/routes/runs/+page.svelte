<script lang="ts">
	import { resolve } from '$app/paths';
	import DemoBanner from '#lib/components/DemoBanner.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	function fmt(d: string | null): string {
		if (!d) return '—';
		const date = new Date(d);
		return Number.isNaN(date.getTime()) ? d : date.toLocaleString();
	}
</script>

<svelte:head>
	<title>Quartu — runs</title>
</svelte:head>

<h1 class="page-title">Runs</h1>
<p class="subtitle">Latest recorded executions across local and cloud jobs.</p>

<DemoBanner mode={data.mode} />

<section class="card">
	{#if data.runs.length === 0}
		<p class="empty">No runs yet.</p>
	{:else}
		<table class="jobs">
			<thead>
				<tr><th>Job</th><th>Started</th><th>Exit</th><th>Trigger</th></tr>
			</thead>
			<tbody>
				{#each data.runs as run (run.id)}
					<tr>
						<td>
							<a href={resolve('/jobs/[id]', { id: run.jobId })}>{run.jobName || run.jobId}</a>
						</td>
						<td>{fmt(run.startedAt)}</td>
						<td>
							{#if run.exitCode === 0}<span class="badge ok">0</span>
							{:else if run.exitCode !== null}<span class="badge failed">{run.exitCode}</span>
							{:else}—{/if}
						</td>
						<td>{run.trigger}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</section>
