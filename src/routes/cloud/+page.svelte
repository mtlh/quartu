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
	Cloudflare Cron Triggers (imported via <code>quartu import-cloudflare</code>) and HTTP jobs fired
	by the Quartu cron Worker every minute. HTTP jobs are the only cloud jobs Quartu executes itself —
	Workers can't run arbitrary shell.
</p>

<DemoBanner mode={data.mode} />

{#if form?.error}<p class="banner" role="alert">{form.error}</p>{/if}
{#if form?.success}
	<p class="banner" role="status">Created HTTP job <strong>{form.name}</strong>.</p>
{/if}

<section class="card" aria-labelledby="new-http-job">
	<h2 id="new-http-job">New HTTP job</h2>
	<form method="POST" action="?/createHttpJob">
		<div class="form-grid">
			<label class="field" for="job-name">
				Name
				<input
					class="text"
					id="job-name"
					name="name"
					placeholder="status-ping"
					autocomplete="off"
					required
				/>
			</label>
			<label class="field" for="job-url">
				URL
				<input
					class="text"
					id="job-url"
					name="url"
					type="url"
					placeholder="https://example.com/healthz"
					autocomplete="off"
					required
				/>
			</label>
			<label class="field" for="job-cron">
				Cron
				<input
					class="text mono"
					id="job-cron"
					name="cron"
					placeholder="*/15 * * * *"
					autocomplete="off"
					required
				/>
			</label>
			<label class="field" for="job-timezone">
				Timezone
				<input
					class="text mono"
					id="job-timezone"
					name="timezone"
					value="UTC"
					list="tzlist"
					autocomplete="off"
				/>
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
			<div class="form-actions">
				<button class="btn" type="submit">Create</button>
			</div>
		</div>
	</form>
	<p class="hint" id="http-job-hint">
		Requires the live database (demo mode is read-only). A run is recorded on every fire;
		non-2xx/3xx responses count as failures.
	</p>
</section>

<section class="card card--table" aria-label="Cloud jobs">
	<JobTable jobs={data.jobs} caption="Cloud jobs" />
</section>
