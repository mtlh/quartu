<script lang="ts">
	import { dateTimeAttr, formatDateTime, formatDurationMs, formatPercent } from '#lib/format';
	import type { RunSeries, RunSeriesBucket } from '#lib/run-series';
	import type { Run } from '#lib/types';

	/**
	 * Hand-rolled SVG graphs (no chart dependency, server-rendered):
	 * per-run durations over time + success rate per bucket. Every point
	 * carries a <title>, axes are labelled, and a data table mirrors the
	 * series for assistive tech / non-visual reading.
	 */
	let {
		series,
		runs,
		durationLabel = 'Duration'
	}: { series: RunSeries; runs: Run[]; durationLabel?: string } = $props();

	const W = 720;
	const H = 190;
	const PAD = { top: 12, right: 12, bottom: 28, left: 62 };
	const plotW = W - PAD.left - PAD.right;
	const plotH = H - PAD.top - PAD.bottom;

	const bucketMs = $derived(series.bucket === 'hour' ? 3_600_000 : 86_400_000);
	const domainStart = $derived(
		series.buckets.length > 0 ? new Date(series.buckets[0]!.bucketStart).getTime() : Date.now()
	);
	const domainEnd = $derived(domainStart + Math.max(1, series.buckets.length) * bucketMs);

	const xForTime = (t: number) =>
		PAD.left + ((t - domainStart) / Math.max(1, domainEnd - domainStart)) * plotW;

	const durationPoints = $derived(
		runs
			.filter((r) => r.durationMs !== null && r.durationMs !== undefined)
			.map((r) => ({ t: new Date(r.startedAt).getTime(), run: r }))
			.filter((p) => p.t >= domainStart && p.t < domainEnd)
			.sort((a, b) => a.t - b.t)
	);
	const maxDuration = $derived(
		Math.max(
			1,
			...durationPoints.map((p) => p.run.durationMs ?? 0),
			...series.buckets.map((b) => b.maxDurationMs ?? 0)
		) * 1.12
	);
	const yForDuration = (ms: number) => PAD.top + plotH - (ms / maxDuration) * plotH;
	const durationPolyline = $derived(
		durationPoints
			.map((p) => `${xForTime(p.t).toFixed(1)},${yForDuration(p.run.durationMs ?? 0).toFixed(1)}`)
			.join(' ')
	);
	const avgDuration = $derived.by(() => {
		const withDuration = durationPoints.map((p) => p.run.durationMs ?? 0);
		return withDuration.length > 0
			? Math.round(withDuration.reduce((a, b) => a + b, 0) / withDuration.length)
			: null;
	});

	// Success-rate line, split into segments at buckets with no exited runs.
	const successSegments = $derived.by(() => {
		const segments: { x: number; y: number; bucket: RunSeriesBucket }[][] = [];
		let current: { x: number; y: number; bucket: RunSeriesBucket }[] = [];
		series.buckets.forEach((b, i) => {
			if (b.successRate === null) {
				if (current.length > 0) segments.push(current);
				current = [];
				return;
			}
			const x = PAD.left + ((i + 0.5) / Math.max(1, series.buckets.length)) * plotW;
			const y = PAD.top + plotH - b.successRate * plotH;
			current.push({ x, y, bucket: b });
		});
		if (current.length > 0) segments.push(current);
		return segments;
	});
	const yForRate = (rate: number) => PAD.top + plotH - rate * plotH;

	const totalRuns = $derived(series.buckets.reduce((a, b) => a + b.runCount, 0));
	const fmtBucket = (b: RunSeriesBucket) =>
		series.bucket === 'hour' ? formatDateTime(b.bucketStart) : b.bucketStart.slice(0, 10);
</script>

<div class="run-charts">
	<p class="hint">
		{totalRuns} run{totalRuns === 1 ? '' : 's'} in the last {series.windowDays} day{series.windowDays ===
		1
			? ''
			: 's'} ({series.bucket === 'hour' ? 'hourly' : 'daily'} buckets)
		{#if avgDuration !== null}· avg {formatDurationMs(avgDuration)}{/if}
	</p>

	{#if durationPoints.length === 0}
		<p class="empty">No durations recorded in this window yet.</p>
	{:else}
		<h3>{durationLabel} over time</h3>
		<svg
			class="run-chart"
			viewBox="0 0 {W} {H}"
			role="img"
			aria-label="{durationLabel} per run over the last {series.windowDays} days. Max {formatDurationMs(
				maxDuration
			)}."
		>
			{#each [0, 0.5, 1] as f (f)}
				<line
					class="chart-grid"
					x1={PAD.left}
					x2={W - PAD.right}
					y1={yForDuration(maxDuration * f)}
					y2={yForDuration(maxDuration * f)}
				/>
				<text
					class="chart-label"
					x={PAD.left - 6}
					y={yForDuration(maxDuration * f) + 3}
					text-anchor="end"
				>
					{formatDurationMs(maxDuration * f)}
				</text>
			{/each}
			{#if avgDuration !== null}
				<line
					class="chart-avg"
					x1={PAD.left}
					x2={W - PAD.right}
					y1={yForDuration(avgDuration)}
					y2={yForDuration(avgDuration)}
				>
					<title>Average {formatDurationMs(avgDuration)}</title>
				</line>
			{/if}
			{#if durationPolyline}
				<polyline class="chart-line" points={durationPolyline} />
			{/if}
			{#each durationPoints as p (p.run.id)}
				<circle
					class="chart-point"
					cx={xForTime(p.t)}
					cy={yForDuration(p.run.durationMs ?? 0)}
					r="3"
				>
					<title>
						{formatDateTime(p.run.startedAt)} — {formatDurationMs(p.run.durationMs)} (exit {p.run
							.exitCode ?? '—'})
					</title>
				</circle>
			{/each}
			{#if series.buckets.length > 0}
				<text class="chart-label" x={PAD.left} y={H - 8}>
					{fmtBucket(series.buckets[0]!)}
				</text>
				<text class="chart-label" x={W - PAD.right} y={H - 8} text-anchor="end">
					{fmtBucket(series.buckets[series.buckets.length - 1]!)}
				</text>
			{/if}
		</svg>
	{/if}

	<h3>Success rate per {series.bucket === 'hour' ? 'hour' : 'day'}</h3>
	{#if successSegments.length === 0}
		<p class="empty">No completed runs in this window yet.</p>
	{:else}
		<svg
			class="run-chart"
			viewBox="0 0 {W} {H}"
			role="img"
			aria-label="Success rate per {series.bucket} over the last {series.windowDays} days."
		>
			{#each [0, 0.5, 1] as f (f)}
				<line
					class="chart-grid"
					x1={PAD.left}
					x2={W - PAD.right}
					y1={yForRate(f)}
					y2={yForRate(f)}
				/>
				<text class="chart-label" x={PAD.left - 6} y={yForRate(f) + 3} text-anchor="end">
					{Math.round(f * 100)}%
				</text>
			{/each}
			{#each successSegments as seg, si (si)}
				{#if seg.length > 1}
					<polyline
						class="chart-line chart-line--success"
						points={seg.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}
					/>
				{/if}
				{#each seg as p (p.bucket.bucketStart)}
					<circle
						class="chart-point"
						class:chart-point--failed={p.bucket.successRate !== null && p.bucket.successRate < 1}
						cx={p.x}
						cy={p.y}
						r="3"
					>
						<title>
							{fmtBucket(p.bucket)} — {formatPercent(p.bucket.successRate)} ({p.bucket
								.successCount}/
							{p.bucket.successCount + p.bucket.failureCount} succeeded)
						</title>
					</circle>
				{/each}
			{/each}
			{#if series.buckets.length > 0}
				<text class="chart-label" x={PAD.left} y={H - 8}>
					{fmtBucket(series.buckets[0]!)}
				</text>
				<text class="chart-label" x={W - PAD.right} y={H - 8} text-anchor="end">
					{fmtBucket(series.buckets[series.buckets.length - 1]!)}
				</text>
			{/if}
		</svg>
	{/if}

	<details>
		<summary>Chart data (table)</summary>
		<!-- Scrollable regions must be keyboard-focusable. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="table-wrap" tabindex="0" role="region" aria-label="Run series data">
			<table class="jobs">
				<caption class="visually-hidden">
					Runs per {series.bucket} over the last {series.windowDays} days
				</caption>
				<thead>
					<tr>
						<th scope="col">{series.bucket === 'hour' ? 'Hour' : 'Day'}</th>
						<th scope="col">Runs</th>
						<th scope="col">Success</th>
						<th scope="col">Avg duration</th>
						<th scope="col">Max duration</th>
					</tr>
				</thead>
				<tbody>
					{#each series.buckets as b (b.bucketStart)}
						<tr>
							<td>
								<time datetime={dateTimeAttr(b.bucketStart)}>{fmtBucket(b)}</time>
							</td>
							<td>{b.runCount}</td>
							<td>{formatPercent(b.successRate)}</td>
							<td class="mono">{formatDurationMs(b.avgDurationMs)}</td>
							<td class="mono">{formatDurationMs(b.maxDurationMs)}</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</details>
</div>

<style>
	.run-chart {
		width: 100%;
		height: auto;
		display: block;
	}
	.run-chart :global(.chart-grid) {
		stroke: var(--border);
		stroke-width: 1;
	}
	.run-chart :global(.chart-label) {
		fill: var(--muted);
		font-size: 11px;
	}
	.run-chart :global(.chart-line) {
		fill: none;
		stroke: var(--accent);
		stroke-width: 2;
	}
	.run-chart :global(.chart-line--success) {
		stroke: var(--text);
	}
	.run-chart :global(.chart-point) {
		fill: var(--surface);
		stroke: var(--accent);
		stroke-width: 1.5;
	}
	.run-chart :global(.chart-point--failed) {
		fill: var(--accent);
	}
	.run-chart :global(.chart-avg) {
		stroke: var(--muted);
		stroke-width: 1;
		stroke-dasharray: 4 3;
	}
</style>
