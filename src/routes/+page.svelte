<script lang="ts">
	import DemoBanner from '#lib/components/DemoBanner.svelte';
	import JobTable from '#lib/components/JobTable.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Quartu — overview</title>
</svelte:head>

<h1 class="page-title">Overview</h1>
<p class="subtitle">Every cron you own, in one place.</p>

<DemoBanner mode={data.mode} />

<div class="stats">
	<div class="stat">
		<div class="num">{data.counts.local}</div>
		<div class="label">Local jobs</div>
	</div>
	<div class="stat">
		<div class="num">{data.counts.cloud}</div>
		<div class="label">Cloud jobs</div>
	</div>
	<div class="stat">
		<div class="num">{data.counts.failed}</div>
		<div class="label">Failing now</div>
	</div>
	<div class="stat">
		<div class="num">{data.counts.onlineMachines}/{data.machines.length}</div>
		<div class="label">Machines online</div>
	</div>
</div>

{#if data.failed.length > 0}
	<section class="card">
		<h2>⚠ Needs attention</h2>
		<JobTable jobs={data.failed} />
	</section>
{/if}

<section class="card">
	<h2>Coming up</h2>
	<JobTable jobs={data.upcoming} />
</section>

<section class="card">
	<h2>Machines</h2>
	{#if data.machines.length === 0}
		<p class="empty">
			No machines registered. Create a token in Settings, then run <span class="mono">
				quartu init
			</span> on a machine.
		</p>
	{:else}
		<table class="jobs">
			<thead>
				<tr><th>Machine</th><th>OS</th><th>CLI</th><th>Last seen</th><th></th></tr>
			</thead>
			<tbody>
				{#each data.machines as m (m.id)}
					<tr>
						<td>{m.name}</td>
						<td class="mono">{m.os || '—'}</td>
						<td class="mono">{m.cliVersion || '—'}</td>
						<td>{m.lastSeenAt ? new Date(m.lastSeenAt).toLocaleString() : 'never'}</td>
						<td>
							<span class="badge {m.online ? 'ok' : ''}">{m.online ? 'online' : 'offline'}</span>
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</section>
