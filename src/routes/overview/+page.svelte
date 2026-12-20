<script lang="ts">
	import DemoBanner from '#lib/components/DemoBanner.svelte';
	import JobTable from '#lib/components/JobTable.svelte';
	import RunSeriesChart from '#lib/components/RunSeriesChart.svelte';
	import { dateTimeAttr, formatDateTime, formatDurationMs, formatPercent } from '#lib/format';
	import { scrollAffordance } from '#lib/scroll-affordance';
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
		<div class="num" class:alert={data.counts.failed > 0}>{data.counts.failed}</div>
		<div class="label">Failing now</div>
	</div>
	<div class="stat">
		<div class="num">{data.counts.onlineMachines}/{data.machines.length}</div>
		<div class="label">Machines online</div>
	</div>
</div>

<section class="card" aria-labelledby="run-stats">
	<h2 id="run-stats">Runs — last {data.overviewStats.windowDays} days</h2>
	<dl class="dl">
		<dt>Runs</dt>
		<dd>{data.overviewStats.runCount}</dd>
		<dt>Success rate</dt>
		<dd>{formatPercent(data.overviewStats.successRate)}</dd>
		<dt>Average duration</dt>
		<dd class="mono">{formatDurationMs(data.overviewStats.avgDurationMs)}</dd>
		<dt>Max duration</dt>
		<dd class="mono">{formatDurationMs(data.overviewStats.maxDurationMs)}</dd>
	</dl>
	<RunSeriesChart series={data.series} runs={data.runs} durationLabel="Duration (latest 50 runs)" />
</section>

{#if data.failed.length > 0}
	<section class="card card--table" aria-labelledby="needs-attention">
		<h2 id="needs-attention">Needs attention</h2>
		<JobTable jobs={data.failed} caption="Failing jobs" />
	</section>
{/if}

<section class="card card--table" aria-labelledby="coming-up">
	<h2 id="coming-up">Coming up</h2>
	<JobTable jobs={data.upcoming} caption="Upcoming jobs" />
</section>

<section class="card card--table" aria-labelledby="machines">
	<h2 id="machines">Machines</h2>
	{#if data.machines.length === 0}
		<p class="empty">
			No machines registered. Create a token in Settings, then run <code>quartu init</code> on a machine.
		</p>
	{:else}
		<div class="table-scroll" use:scrollAffordance>
			<p class="table-scroll-hint" id="machines-scroll-hint">Scroll sideways to see all columns</p>
			<!-- Scrollable regions must be keyboard-focusable. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-wrap" tabindex="0" role="region" aria-label="Machines table">
				<table class="jobs">
					<colgroup class="cg-machines">
						<col /><col /><col /><col /><col />
					</colgroup>
					<caption class="visually-hidden">Machines</caption>
					<thead>
						<tr>
							<th scope="col">Machine</th>
							<th scope="col">OS</th>
							<th scope="col">CLI</th>
							<th scope="col">Last seen</th>
							<th scope="col">Status</th>
						</tr>
					</thead>
					<tbody>
						{#each data.machines as m (m.id)}
							<tr>
								<td>{m.name}</td>
								<td class="mono">{m.os || '—'}</td>
								<td class="mono">{m.cliVersion || '—'}</td>
								<td>
									{#if m.lastSeenAt}
										<time datetime={dateTimeAttr(m.lastSeenAt)}>
											{formatDateTime(m.lastSeenAt)}
										</time>
									{:else}
										never
									{/if}
								</td>
								<td>
									<span class="badge {m.online ? 'ok' : 'off'}">
										{m.online ? 'online' : 'offline'}
									</span>
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
	{/if}
</section>
