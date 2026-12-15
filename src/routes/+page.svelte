<script lang="ts">
	import { resolve } from '$app/paths';
	import GitHubIcon from '#lib/components/GitHubIcon.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const githubHref = resolve('/auth/github') + '?next=' + encodeURIComponent('/overview');
</script>

<svelte:head>
	<title>Quartu — cron control plane</title>
	<meta name="description" content="Quartu — every cron you own, local and cloud, in one place." />
</svelte:head>

<section class="home-hero">
	<h1 class="home-title">Quartu<span class="home-dot" aria-hidden="true">.</span></h1>
	<p class="home-lede">Every cron you own, in one place.</p>
	<p class="home-copy">
		Local jobs on your machines, HTTP jobs in the cloud — synced into one registry. Commands never
		leave the machine they run on.
	</p>

	<div class="btn-row home-cta">
		{#if data.authed}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
			<a class="btn" href={resolve('/overview')}>Open the overview</a>
			<p class="hint">Signed in{data.allowOpen ? ' (local demo mode)' : ''}.</p>
		{:else if data.githubConfigured}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
			<a class="btn" href={githubHref}>
				<GitHubIcon />
				Sign in with GitHub
			</a>
			<p class="hint">Allow-listed GitHub accounts only.</p>
		{:else}
			<p class="hint">
				GitHub sign-in is not configured on this instance yet. Set
				<code>QUARTU_GITHUB_CLIENT_ID</code>, <code>QUARTU_GITHUB_CLIENT_SECRET</code> and
				<code>QUARTU_ALLOWED_GITHUB_USERS</code> to enable it.
			</p>
		{/if}
	</div>
</section>

<section class="home-cards" aria-label="What Quartu keeps track of">
	<div class="card">
		<h2>Local jobs</h2>
		<p>
			Opt-in <span class="mono">\Quartu\</span> Task Scheduler tasks and <code>.quartu.json</code>
			jobs, synced by the CLI.
		</p>
	</div>
	<div class="card">
		<h2>Cloud HTTP jobs</h2>
		<p>URLs pinged on a cron schedule, with headers, timeouts, and expected responses.</p>
	</div>
	<div class="card">
		<h2>Runs &amp; machines</h2>
		<p>
			Failures, upcoming runs, and online machines — in the dashboard or <code>quartu status</code>.
		</p>
	</div>
</section>

<section class="card" aria-labelledby="getting-started">
	<h2 id="getting-started">Getting started</h2>
	<p>Create a token in Settings, then run on each machine:</p>
	<pre
		class="output">quartu init --server https://your-quartu.example.com --token qt_... --name my-pc
quartu doctor
quartu sync</pre>
</section>
