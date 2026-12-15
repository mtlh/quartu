<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const job = $derived(data.job);

	function fmt(d: string | null): string {
		if (!d) return '—';
		const date = new Date(d);
		return Number.isNaN(date.getTime()) ? d : date.toLocaleString();
	}
</script>

<svelte:head>
	<title>{job.name} — Quartu</title>
</svelte:head>

<p><a href={job.target === 'local' ? resolve('/local') : resolve('/cloud')}>← back</a></p>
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

<section class="card">
	<dl class="dl">
		<dt>Schedule</dt>
		<dd class="mono">
			{job.cronExpr ?? job.nativeSchedule ?? '—'} <span class="muted">({job.timezone})</span>
		</dd>
		<dt>Command</dt>
		<dd class="mono">
			{job.url ??
				(job.command
					? job.command
					: job.commandFingerprint
						? `withheld on ${job.machineName ?? 'your machine'} · sha256:${job.commandFingerprint.slice(0, 8)}… (fingerprint only — the command itself never leaves that machine)`
						: 'Withheld — local commands are never synced to Quartu')}
		</dd>
		{#if job.cwd}<dt>Working dir</dt>
			<dd class="mono">{job.cwd}</dd>{/if}
		{#if job.nativeId}<dt>Native ID</dt>
			<dd class="mono">{job.nativeId}</dd>{/if}
		<dt>Machine</dt>
		<dd>{job.machineName ?? '— (cloud)'}</dd>
		<dt>Last status</dt>
		<dd>{job.lastStatus ?? 'unknown'}</dd>
		<dt>Last run</dt>
		<dd>{fmt(job.lastRunAt)}</dd>
		<dt>Next run</dt>
		<dd>{job.enabled ? fmt(job.nextRunAt) : '— (disabled)'}</dd>
		{#if job.enabled && data.previews.length > 0}
			<dt>Upcoming</dt>
			<dd>
				{#each data.previews as p (p)}
					<span class="mono">{fmt(p)}</span><br />
				{/each}
			</dd>
		{/if}
		{#if job.tags.length > 0}<dt>Tags</dt>
			<dd>{job.tags.join(', ')}</dd>{/if}
	</dl>

	<form method="POST" action="?/toggle" style="margin-top:1rem">
		<input type="hidden" name="enabled" value={String(!job.enabled)} />
		<button class="btn secondary" type="submit">
			{job.enabled ? 'Disable job' : 'Enable job'}
		</button>
		<span class="muted" style="margin-left:0.5rem">
			Registry flag only for local jobs — the native scheduler entry is changed by <span
				class="mono"
			>
				quartu install/uninstall
			</span>. Cloud/HTTP jobs honour this flag immediately.
		</span>
	</form>
</section>

<section class="card">
	<h2>Run history</h2>
	{#if data.runs.length === 0}
		<p class="empty">
			No runs recorded yet. Runs are reported by <span class="mono">quartu run</span> (Phase 3) or Phase
			4 cloud execution.
		</p>
	{:else}
		<table class="jobs">
			<thead>
				<tr><th>Started</th><th>Trigger</th><th>Exit</th><th>Output</th></tr>
			</thead>
			<tbody>
				{#each data.runs as run (run.id)}
					<tr>
						<td>{fmt(run.startedAt)}</td>
						<td>{run.trigger}</td>
						<td>{run.exitCode ?? '—'}</td>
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
	{/if}
</section>
