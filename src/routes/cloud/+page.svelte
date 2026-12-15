<script lang="ts">
	import DemoBanner from '#lib/components/DemoBanner.svelte';
	import JobTable from '#lib/components/JobTable.svelte';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Quartu — cloud jobs</title>
</svelte:head>

<h1 class="page-title">Cloud</h1>
<p class="subtitle">
	Cloudflare Cron Triggers (imported via <span class="mono">quartu import-cloudflare</span>) and
	HTTP jobs fired by the Quartu cron Worker every minute. HTTP jobs are the only cloud jobs Quartu
	executes itself — Workers can't run arbitrary shell.
</p>

<DemoBanner mode={data.mode} />

{#if form?.error}<p class="banner">{form.error}</p>{/if}
{#if form?.success}<p class="banner">Created HTTP job <strong>{form.name}</strong>.</p>{/if}

<section class="card">
	<h2>New HTTP job</h2>
	<form method="POST" action="?/createHttpJob">
		<label>
			Name
			<input class="text" name="name" placeholder="status-ping" required />
		</label>
		<label style="margin-left:0.5rem">
			URL
			<input
				class="text"
				name="url"
				type="url"
				placeholder="https://example.com/healthz"
				required
			/>
		</label>
		<label style="margin-left:0.5rem">
			Cron
			<input
				class="text mono"
				name="cron"
				placeholder="*/15 * * * *"
				required
				style="min-width:11rem"
			/>
		</label>
		<label style="margin-left:0.5rem">
			Timezone
			<input class="text mono" name="timezone" value="UTC" list="tzlist" style="min-width:10rem" />
			<datalist id="tzlist">
				<option value="UTC"></option>
				<option value="Europe/London"></option>
				<option value="Europe/Paris"></option>
				<option value="America/New_York"></option>
				<option value="America/Los_Angeles"></option>
				<option value="Asia/Tokyo"></option>
				<option value="Australia/Sydney"></option>
			</datalist>
		</label>
		<button class="btn" type="submit" style="margin-left:0.75rem">Create</button>
	</form>
	<p class="muted" style="margin-top:0.5rem">
		Requires the live database (demo mode is read-only). A run is recorded on every fire;
		non-2xx/3xx responses count as failures.
	</p>
</section>

<section class="card">
	<JobTable jobs={data.jobs} />
</section>
