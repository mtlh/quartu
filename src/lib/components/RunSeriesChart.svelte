<script lang="ts">
	import { dateTimeAttr, formatDateTime, formatDurationMs, formatPercent } from '#lib/format';
	import { DAY_MS, scopeSeriesBucketsToData, seriesBucketMs } from '#lib/run-series';
	import { scrollAffordance } from '#lib/scroll-affordance';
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
	const hintId = $props.id();
	const H = 190;
	const PAD = { top: 12, right: 12, bottom: 28, left: 62 };
	const plotW = W - PAD.left - PAD.right;
	const plotH = H - PAD.top - PAD.bottom;

	const bucketMs = $derived(seriesBucketMs(series.bucket));
	// Scope every diagram to the data it actually has: drop empty buckets at
	// either end of the queried window (the shaping helpers already trim;
	// this also covers older servers returning the full gap-filled window).
	// Gaps between recorded runs stay, so lines still break where no runs exited.
	const scopedBuckets = $derived(scopeSeriesBucketsToData(series.buckets));
	const domainStart = $derived(
		scopedBuckets.length > 0 ? new Date(scopedBuckets[0].bucketStart).getTime() : Date.now()
	);
	const domainEnd = $derived(domainStart + Math.max(1, scopedBuckets.length) * bucketMs);

	const durationPoints = $derived(
		runs
			.filter((r) => r.durationMs !== null)
			.map((r) => ({ t: new Date(r.startedAt).getTime(), run: r }))
			.filter((p) => p.t >= domainStart && p.t < domainEnd)
			.sort((a, b) => a.t - b.t)
	);
	// Duration x-domain scoped to the plotted runs themselves (padded so the
	// first/last points are not flush with the edges; a single instant gets
	// a centred hour-wide domain), instead of the bucket/window span.
	const durationDomain = $derived.by(() => {
		if (durationPoints.length === 0) return null;
		const first = durationPoints[0].t;
		const last = durationPoints[durationPoints.length - 1].t;
		const span = last - first;
		const pad = span > 0 ? span * 0.1 : 1_800_000;
		return { start: first - pad, end: last + pad };
	});
	const xForTime = (t: number) => {
		if (!durationDomain) return PAD.left;
		const span = Math.max(1, durationDomain.end - durationDomain.start);
		return PAD.left + ((t - durationDomain.start) / span) * plotW;
	};
	const maxDuration = $derived(
		Math.max(
			1,
			...durationPoints.map((p) => p.run.durationMs ?? 0),
			...scopedBuckets.map((b) => b.maxDurationMs ?? 0)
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
		scopedBuckets.forEach((b, i) => {
			if (b.successRate === null) {
				if (current.length > 0) segments.push(current);
				current = [];
				return;
			}
			const x = PAD.left + ((i + 0.5) / Math.max(1, scopedBuckets.length)) * plotW;
			const y = PAD.top + plotH - b.successRate * plotH;
			current.push({ x, y, bucket: b });
		});
		if (current.length > 0) segments.push(current);
		return segments;
	});
	const yForRate = (rate: number) => PAD.top + plotH - rate * plotH;

	const totalRuns = $derived(scopedBuckets.reduce((a, b) => a + b.runCount, 0));
	const fmtBucket = (b: RunSeriesBucket) =>
		series.bucket === 'hour' ? formatDateTime(b.bucketStart) : b.bucketStart.slice(0, 10);
	// Actual recorded range of the scoped buckets (null when nothing recorded).
	const rangeLabel = $derived.by(() => {
		if (scopedBuckets.length === 0) return null;
		const first = fmtBucket(scopedBuckets[0]);
		const last = fmtBucket(scopedBuckets[scopedBuckets.length - 1]);
		return first === last ? first : `${first} – ${last}`;
	});
	const windowPhrase = $derived(
		rangeLabel
			? rangeLabel
			: `the last ${series.windowDays} day${series.windowDays === 1 ? '' : 's'}`
	);
	// Duration axis endpoints: the first/last plotted runs (times within a
	// day, dates beyond that).
	const fmtPointTime = (t: number) => {
		const span = durationDomain ? durationDomain.end - durationDomain.start : 0;
		const iso = new Date(t).toISOString();
		return span < DAY_MS ? formatDateTime(iso) : iso.slice(0, 10);
	};
</script>

<div class="run-charts">
	<p class="hint">
		{totalRuns}
		run{totalRuns === 1 ? '' : 's'}
		{#if rangeLabel}from {rangeLabel}{:else}in the last {series.windowDays} day{series.windowDays ===
			1
				? ''
				: 's'}{/if}
		({series.bucket === 'hour' ? 'hourly' : 'daily'} buckets)
		{#if avgDuration !== null}· avg {formatDurationMs(avgDuration)}{/if}
	</p>

	{#if durationPoints.length === 0}
		<p class="empty">No durations recorded yet.</p>
	{:else}
		<h3>{durationLabel} over time</h3>
		<!-- On narrow screens the SVG keeps a readable minimum width and scrolls inside this keyboard-focusable region instead of shrinking labels and points into illegibility. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="chart-wrap" tabindex="0" role="region" aria-label="{durationLabel} over time chart">
			<svg
				class="run-chart"
				viewBox="0 0 {W} {H}"
				role="img"
				aria-label="{durationLabel} per run over {windowPhrase}. Max {formatDurationMs(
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
						r="4"
					>
						<title>
							{formatDateTime(p.run.startedAt)} — {formatDurationMs(p.run.durationMs)} (exit {p.run
								.exitCode ?? '—'})
						</title>
					</circle>
				{/each}
				{#if durationPoints.length > 0}
					{#if durationPoints[0].t === durationPoints[durationPoints.length - 1].t}
						<text
							class="chart-label"
							x={xForTime(durationPoints[0].t)}
							y={H - 8}
							text-anchor="middle"
						>
							{fmtPointTime(durationPoints[0].t)}
						</text>
					{:else}
						<text class="chart-label" x={PAD.left} y={H - 8}>
							{fmtPointTime(durationPoints[0].t)}
						</text>
						<text class="chart-label" x={W - PAD.right} y={H - 8} text-anchor="end">
							{fmtPointTime(durationPoints[durationPoints.length - 1].t)}
						</text>
					{/if}
				{/if}
			</svg>
		</div>
	{/if}

	<h3>Success rate per {series.bucket === 'hour' ? 'hour' : 'day'}</h3>
	{#if successSegments.length === 0}
		<p class="empty">No completed runs recorded yet.</p>
	{:else}
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="chart-wrap" tabindex="0" role="region" aria-label="Success rate chart">
			<svg
				class="run-chart"
				viewBox="0 0 {W} {H}"
				role="img"
				aria-label="Success rate per {series.bucket} over {windowPhrase}."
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
							r="4"
						>
							<title>
								{fmtBucket(p.bucket)} — {formatPercent(p.bucket.successRate)} ({p.bucket
									.successCount}/
								{p.bucket.successCount + p.bucket.failureCount} succeeded)
							</title>
						</circle>
					{/each}
				{/each}
				{#if scopedBuckets.length > 0}
					<text class="chart-label" x={PAD.left} y={H - 8}>
						{fmtBucket(scopedBuckets[0])}
					</text>
					<text class="chart-label" x={W - PAD.right} y={H - 8} text-anchor="end">
						{fmtBucket(scopedBuckets[scopedBuckets.length - 1])}
					</text>
				{/if}
			</svg>
		</div>
	{/if}

	<details>
		<summary>Chart data (table)</summary>
		<div class="table-scroll" use:scrollAffordance>
			<p class="table-scroll-hint" id={hintId}>Scroll sideways to see all columns</p>
			<!-- Scrollable regions must be keyboard-focusable. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-wrap" tabindex="0" role="region" aria-label="Run series data">
				<table class="jobs">
					<colgroup class="cg-series">
						<col /><col /><col /><col /><col />
					</colgroup>
					<caption class="visually-hidden">
						Runs per {series.bucket} over {windowPhrase}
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
						{#each scopedBuckets as b (b.bucketStart)}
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
		</div>
	</details>
</div>

<style>
	.chart-wrap {
		overflow-x: auto;
		max-width: 100%;
	}
	/* Inset ring for the scroll container, whose outline would be clipped. */
	.chart-wrap:focus-visible {
		outline-offset: -2px;
	}
	.run-chart {
		width: 100%;
		/* Below this width the 720-unit viewBox would scale labels and points
		   below legible sizes; keep 1:1 physical sizes and scroll instead. */
		min-width: 720px;
		height: auto;
		display: block;
	}
	.run-chart :global(.chart-grid) {
		stroke: var(--border);
		stroke-width: 1;
	}
	.run-chart :global(.chart-label) {
		fill: var(--muted);
		font-size: 12px;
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
