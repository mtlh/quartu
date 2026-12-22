<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { tick } from 'svelte';
	import DemoBanner from '#lib/components/DemoBanner.svelte';
	import JobTable from '#lib/components/JobTable.svelte';
	import { JITTER_MAX_SECONDS } from '#lib/jitter';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let submitting = $state(false);
	let createDetails = $state<HTMLDetailsElement | null>(null);
	let successBanner = $state<HTMLElement | null>(null);
	let errorBanner = $state<HTMLElement | null>(null);

	const createHttpJob: SubmitFunction = ({ cancel }) => {
		if (submitting) {
			cancel();
			return;
		}
		submitting = true;
		return async ({ result, update }) => {
			try {
				await update();
				if (result.type === 'failure' || result.type === 'error') {
					if (createDetails) createDetails.open = true;
				}
				await tick();
				if (result.type === 'failure' || result.type === 'error') {
					if (errorBanner) {
						errorBanner.focus({ preventScroll: true });
						errorBanner.scrollIntoView({ block: 'center' });
					}
				} else if (successBanner) {
					successBanner.focus({ preventScroll: true });
					successBanner.scrollIntoView({ block: 'center' });
				}
			} finally {
				submitting = false;
			}
		};
	};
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

{#if form?.error}
	<p class="banner" role="alert" tabindex="-1" bind:this={errorBanner}>{form.error}</p>
{/if}
{#if form?.success}
	<p class="banner" role="status" tabindex="-1" bind:this={successBanner}>
		{form.created ? 'Created' : 'Updated'} HTTP job <strong>{form.name}</strong> (same-name jobs are updated,
		not duplicated).
	</p>
{/if}

<!-- Create form is behind a native <details> toggle: the page opens
	     straight on the cron list, and a failed submit re-opens it. The
	     form itself is enhanced (no full-page reload) when JS is available. -->
<details class="create-details" open={!!form?.error} bind:this={createDetails}>
	<!-- No aria-label and no aria-hidden: the accessible name comes from the
	     visible content so it contains both "Cloud jobs" and the current
	     action ("+ New HTTP job" / "− Hide form"). Voice-control users can
	     match the visible text (WCAG 2.5.3; Lighthouse
	     label-content-name-mismatch) and screen readers hear the action. -->
	<summary class="create-toggle">
		<h2>Cloud jobs</h2>
		<span class="btn create-toggle-btn">
			<span class="when-closed">+ New HTTP job</span>
			<span class="when-open">− Hide form</span>
		</span>
	</summary>

	<form
		class="card create-panel"
		method="POST"
		action="?/createHttpJob"
		aria-labelledby="new-http-job"
		use:enhance={createHttpJob}
		aria-busy={submitting}
	>
		<h2 id="new-http-job">New HTTP job</h2>
		<div class="form-group">
			<h3 class="form-group-title">Destination</h3>
			<div class="job-form-grid">
				<div class="field field--name">
					<label for="job-name"><span class="field-head">Name</span></label>
					<input
						class="text"
						id="job-name"
						name="name"
						placeholder="status-ping"
						autocomplete="off"
						aria-describedby="job-name-help"
						required
					/>
					<span class="field-help" id="job-name-help">
						An existing job with this name is updated, not duplicated.
					</span>
				</div>
				<div class="field field--url">
					<label for="job-url"><span class="field-head">URL</span></label>
					<input
						class="text"
						id="job-url"
						name="url"
						type="url"
						inputmode="url"
						spellcheck="false"
						placeholder="https://example.com/healthz"
						autocomplete="off"
						aria-describedby="job-url-help"
						required
					/>
					<span class="field-help" id="job-url-help">
						Fetched on every fire. Must use <code>https://</code> when headers or a body are set.
					</span>
				</div>
			</div>
		</div>

		<div class="form-group">
			<h3 class="form-group-title">Schedule</h3>
			<div class="job-form-grid">
				<div class="field field--cron">
					<label for="job-cron"><span class="field-head">Cron</span></label>
					<input
						class="text mono"
						id="job-cron"
						name="cron"
						placeholder="*/15 * * * *"
						autocomplete="off"
						spellcheck="false"
						aria-describedby="job-cron-help"
						required
					/>
					<span class="field-help" id="job-cron-help">
						minute · hour · day of month · month · day of week. JAN–DEC / SUN–SAT names,
						<code>@daily</code>/<code>@weekly</code> aliases, <code>?</code> (dom/dow), and
						<code>L</code>/<code>W</code>/<code>#</code> specials supported; seconds/year forms are not
						(1-minute execution).
					</span>
				</div>
				<div class="field field--tz">
					<label for="job-timezone">
						<span class="field-head">Timezone <span class="field-opt">Optional</span></span>
					</label>
					<input
						class="text mono"
						id="job-timezone"
						name="timezone"
						value="UTC"
						list="tzlist"
						autocomplete="off"
						spellcheck="false"
						aria-describedby="job-timezone-help"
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
					<span class="field-help" id="job-timezone-help">IANA name, e.g. Europe/London.</span>
				</div>
				<div class="field field--timeout">
					<label for="job-timeout">
						<span class="field-head">Timeout <span class="field-opt">Optional</span></span>
					</label>
					<input
						class="text mono"
						id="job-timeout"
						name="timeout"
						type="number"
						min="1"
						max="300"
						placeholder="60"
						aria-describedby="job-timeout-help"
					/>
					<span class="field-help" id="job-timeout-help">Seconds, 1–300. Default 60.</span>
				</div>
				<div class="field field--jitter">
					<label for="job-jitter">
						<span class="field-head">Jitter <span class="field-opt">Optional</span></span>
					</label>
					<input
						class="text mono"
						id="job-jitter"
						name="jitter"
						type="number"
						min="0"
						max={JITTER_MAX_SECONDS}
						placeholder="0"
						aria-describedby="job-jitter-help"
					/>
					<span class="field-help" id="job-jitter-help">
						Random delay in seconds, 0–{JITTER_MAX_SECONDS}. Default 0.
					</span>
				</div>
			</div>
		</div>

		<div class="form-group">
			<h3 class="form-group-title">Request</h3>
			<div class="job-form-grid">
				<div class="field field--method">
					<label for="job-method"><span class="field-head">Method</span></label>
					<select
						class="text mono"
						id="job-method"
						name="method"
						aria-describedby="job-method-help"
					>
						<option value="GET" selected>GET</option>
						<option value="POST">POST</option>
						<option value="PUT">PUT</option>
						<option value="PATCH">PATCH</option>
						<option value="DELETE">DELETE</option>
						<option value="HEAD">HEAD</option>
					</select>
					<span class="field-help" id="job-method-help"> Default GET: a plain fetch. </span>
				</div>
				<div class="field field--expected-status">
					<label for="job-expected-status">
						<span class="field-head">Expected status <span class="field-opt">Optional</span></span>
					</label>
					<input
						class="text mono"
						id="job-expected-status"
						name="expectedStatus"
						type="number"
						min="100"
						max="599"
						placeholder="201"
						aria-describedby="job-expected-status-help"
					/>
					<span class="field-help" id="job-expected-status-help">
						Exact status that counts as success. Default: any 2xx/3xx.
					</span>
				</div>
				<div class="field field--body">
					<label for="job-body">
						<span class="field-head">Request body <span class="field-opt">Optional</span></span>
					</label>
					<textarea
						class="text mono"
						id="job-body"
						name="body"
						rows="4"
						spellcheck="false"
						placeholder={'{"hello":"world"}'}
						aria-describedby="job-body-help"></textarea>
					<span class="field-help" id="job-body-help">
						Sent as-is (POST/PUT/PATCH/DELETE only, max 16 KiB). Set Content-Type via headers below.
						Stored but never shown; HTTPS only.
					</span>
				</div>
			</div>
		</div>

		<div class="form-group">
			<h3 class="form-group-title">Checks &amp; headers</h3>
			<div class="job-form-grid">
				<div class="field field--prefix">
					<label for="job-prefix">
						<span class="field-head">
							Expect body prefix <span class="field-opt">Optional</span>
						</span>
					</label>
					<input
						class="text mono"
						id="job-prefix"
						name="expectBodyPrefix"
						placeholder="Leaderboard cycle complete."
						autocomplete="off"
						spellcheck="false"
						aria-describedby="job-prefix-help"
					/>
					<span class="field-help" id="job-prefix-help">
						Response body must start with this text, or the run fails.
					</span>
				</div>
				<div class="field field--headers">
					<label for="job-headers">
						<span class="field-head">Headers <span class="field-opt">Optional</span></span>
					</label>
					<textarea
						class="text mono"
						id="job-headers"
						name="headers"
						rows="3"
						spellcheck="false"
						placeholder="X-Cron-Secret: …"
						aria-describedby="job-headers-help"></textarea>
					<span class="field-help" id="job-headers-help">
						One <code>Name: value</code> per line. Values are stored but never shown; HTTPS only.
					</span>
				</div>
			</div>
		</div>

		<div class="form-footer">
			<p class="hint" id="http-job-hint">
				Requires the live database (demo mode is read-only). A run is recorded on every fire; unless
				an expected status is set, non-2xx/3xx responses count as failures, as do bodies not
				starting with the expected prefix.
			</p>
			<button class="btn" type="submit" disabled={submitting}>
				{submitting ? 'Creating…' : 'Create HTTP job'}
			</button>
		</div>
	</form>
</details>

<section class="card card--table" aria-label="Cloud jobs">
	<JobTable jobs={data.jobs} caption="Cloud jobs" />
</section>
