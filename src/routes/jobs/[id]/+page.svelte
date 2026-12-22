<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { resolve } from '$app/paths';
	import { tick } from 'svelte';
	import RunBadge from '#lib/components/RunBadge.svelte';
	import RunSeriesChart from '#lib/components/RunSeriesChart.svelte';
	import StatusBadge from '#lib/components/StatusBadge.svelte';
	import { dateTimeAttr, formatDateTime, formatDurationMs, formatPercent } from '#lib/format';
	import { jobCommandDetail, jobCommandLabel } from '#lib/job-presentation';
	import { scrollAffordance } from '#lib/scroll-affordance';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const job = $derived(data.job);

	let saving = $state(false);
	let errorBanner = $state<HTMLElement | null>(null);

	const toggle: SubmitFunction = ({ cancel }) => {
		if (saving) {
			cancel();
			return;
		}
		saving = true;
		return async ({ result, update }) => {
			try {
				await update();
				if (result.type === 'failure' || result.type === 'error') {
					await tick();
					errorBanner?.focus({ preventScroll: true });
					errorBanner?.scrollIntoView({ block: 'center' });
				}
			} finally {
				saving = false;
			}
		};
	};
</script>

<svelte:head>
	<title>{job.name} — Quartu</title>
</svelte:head>

<p class="back">
	<a class="back-link" href={job.target === 'local' ? resolve('/local') : resolve('/cloud')}>
		<span aria-hidden="true">←</span> Back to {job.target === 'local' ? 'local' : 'cloud'} jobs
	</a>
</p>
<h1 class="page-title">{job.name}</h1>
<p class="subtitle">
	<span class="badge">{job.target}</span>
	<span class="badge">{job.source}</span>
	{#if job.enabled}<span class="badge ok">enabled</span>{:else}<span class="badge off">
			disabled
		</span>{/if}
</p>

{#if data.mode === 'demo'}
	<p class="banner"><strong>Demo data</strong> — enable/disable is a no-op until D1 is bound.</p>
{/if}
{#if form?.error}
	<p class="banner" role="alert" tabindex="-1" bind:this={errorBanner}>{form.error}</p>
{/if}

<section class="card" aria-label="Job details">
	<dl class="dl">
		<dt>Schedule</dt>
		<dd class="mono">
			{job.cronExpr ?? job.nativeSchedule ?? '—'} <span class="muted">({job.timezone})</span>
		</dd>
		{#if job.jitterSeconds > 0}
			<dt>Jitter</dt>
			<dd class="mono">up to {job.jitterSeconds}s random delay on scheduled runs</dd>
		{/if}
		<dt>{jobCommandLabel(job)}</dt>
		<dd class="mono">
			{jobCommandDetail(job)}
		</dd>
		{#if job.target === 'http'}
			<dt>Method</dt>
			<dd class="mono">{job.method}</dd>
			<dt>Expected status</dt>
			<dd class="mono">{job.expectedStatus ?? 'any 2xx/3xx'}</dd>
			{#if job.bodySet}
				<dt>Body</dt>
				<dd class="mono">set</dd>
			{/if}
			<dt>Timeout</dt>
			<dd class="mono">{job.timeoutMs / 1000}s</dd>
			{#if Object.keys(job.headers).length > 0}
				<dt>Headers</dt>
				<dd class="mono">
					{#each Object.keys(job.headers) as h (h)}
						{h}: •••<br />
					{/each}
				</dd>
			{/if}
			{#if job.expectBodyPrefix}
				<dt>Expect body prefix</dt>
				<dd class="mono">{job.expectBodyPrefix}</dd>
			{/if}
		{/if}
		{#if job.cwd}<dt>Working dir</dt>
			<dd class="mono">{job.cwd}</dd>{/if}
		{#if job.nativeId}<dt>Native ID</dt>
			<dd class="mono">{job.nativeId}</dd>{/if}
		<dt>Machine</dt>
		<dd>{job.machineName ?? '— (cloud)'}</dd>
		<dt>Last status</dt>
		<dd><StatusBadge enabled={job.enabled} status={job.lastStatus} code={job.lastStatusCode} /></dd>
		{#if data.stats}
			<dt>Runs (last {data.stats.windowDays} days)</dt>
			<dd>
				{data.stats.runCount} · {formatPercent(data.stats.successRate)} success · avg
				{formatDurationMs(data.stats.avgDurationMs)} · max {formatDurationMs(
					data.stats.maxDurationMs
				)}
			</dd>
		{/if}
		<dt>Last run</dt>
		<dd>
			<time datetime={dateTimeAttr(job.lastRunAt)}>{formatDateTime(job.lastRunAt)}</time>
		</dd>
		<dt>Next run</dt>
		<dd>
			{#if job.enabled}
				<time datetime={dateTimeAttr(job.nextRunAt)}>{formatDateTime(job.nextRunAt)}</time>
			{:else}
				— (disabled)
			{/if}
		</dd>
		{#if job.enabled && data.previews.length > 0}
			<dt>Upcoming</dt>
			<dd>
				{#each data.previews as p (p)}
					<span class="mono"><time datetime={dateTimeAttr(p)}>{formatDateTime(p)}</time></span><br
					/>
				{/each}
			</dd>
		{/if}
		{#if job.tags.length > 0}<dt>Tags</dt>
			<dd>{job.tags.join(', ')}</dd>{/if}
	</dl>

	<form class="btn-row" method="POST" action="?/toggle" use:enhance={toggle} aria-busy={saving}>
		<input type="hidden" name="enabled" value={String(!job.enabled)} />
		<button class="btn secondary" type="submit" disabled={saving}>
			{saving ? 'Saving…' : job.enabled ? 'Disable job' : 'Enable job'}
		</button>
		<span class="hint">
			Registry flag only for local jobs — the native scheduler entry is changed by <code>
				quartu install/uninstall
			</code>. Cloud/HTTP jobs honour this flag immediately.
		</span>
	</form>
</section>

<section class="card" aria-labelledby="run-graphs">
	<h2 id="run-graphs">Run graphs</h2>
	<RunSeriesChart
		series={data.series}
		runs={data.runs}
		durationLabel={job.target === 'http' ? 'Response time' : 'Duration'}
	/>
</section>

<section class="card card--table" aria-labelledby="run-history">
	<h2 id="run-history">Run history</h2>
	{#if data.runs.length === 0}
		<p class="empty">
			No runs recorded yet. Local runs are reported by <code>quartu run</code>; HTTP jobs record a
			run each time the cron worker fires them.
		</p>
	{:else}
		<div class="table-scroll" use:scrollAffordance>
			<p class="table-scroll-hint" id="history-scroll-hint">Scroll sideways to see all columns</p>
			<!-- Scrollable regions must be keyboard-focusable. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-wrap" tabindex="0" role="region" aria-label="Run history table">
				<table class="jobs">
					<colgroup class="cg-history">
						<col /><col /><col /><col /><col />
					</colgroup>
					<caption class="visually-hidden">Run history for {job.name}</caption>
					<thead>
						<tr>
							<th scope="col">Started</th>
							<th scope="col">Trigger</th>
							<th scope="col">Exit</th>
							<th scope="col">Duration</th>
							<th scope="col">Output</th>
						</tr>
					</thead>
					<tbody>
						{#each data.runs as run (run.id)}
							<tr>
								<td>
									<time datetime={dateTimeAttr(run.startedAt)}>
										{formatDateTime(run.startedAt)}
									</time>
								</td>
								<td>{run.trigger}</td>
								<td><RunBadge {run} /></td>
								<td class="mono">{formatDurationMs(run.durationMs)}</td>
								<td>
									{#if run.stdout}<pre class="output">{run.stdout}</pre>{/if}
									{#if run.stderr}<pre class="output">{run.stderr}</pre>{/if}
									{#if !run.stdout && !run.stderr}<span class="muted">
											{job.target === 'local' ? 'output kept on machine' : '—'}
										</span>{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
	{/if}
</section>
