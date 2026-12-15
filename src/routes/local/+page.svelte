<script lang="ts">
	import DemoBanner from '#lib/components/DemoBanner.svelte';
	import JobTable from '#lib/components/JobTable.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<svelte:head>
	<title>Quartu — local jobs</title>
</svelte:head>

<h1 class="page-title">Local</h1>
<p class="subtitle">
	Jobs on your machines, discovered and reported by <code>quartu</code> on each machine. A machine that
	hasn't synced recently is shown on the overview as offline — Quartu never pretends it can wake a sleeping
	laptop.
</p>

<DemoBanner mode={data.mode} />

<section class="card card--table" aria-label="Local jobs">
	<JobTable jobs={data.jobs} caption="Local jobs" />
</section>
