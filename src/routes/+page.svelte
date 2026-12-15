<script lang="ts">
	import { resolve } from '$app/paths';
	import GitHubIcon from '#lib/components/GitHubIcon.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const githubHref = resolve('/auth/github') + '?next=' + encodeURIComponent('/overview');
</script>

<svelte:head>
	<title>Quartu — cron control plane</title>
	<meta
		name="description"
		content="Quartu — every cron you own, local and cloud, in one place. Local jobs stay on your machines; HTTP jobs run on a schedule in the cloud."
	/>
</svelte:head>

<section class="home-hero">
	<h1 class="home-title">Quartu<span class="home-dot" aria-hidden="true">.</span></h1>
	<p class="home-lede">Every cron you own, in one place.</p>
	<p class="home-copy">
		No more jobs scattered across Task Scheduler, crontabs and miscellaneous services. The Quartu
		CLI discovers the local jobs on each of your machines and syncs them — schedule and status only,
		never the commands — into one registry you can check from anywhere. HTTP jobs are fired on
		schedule by a small cloud cron worker.
	</p>

	<div class="btn-row home-cta">
		{#if data.authed}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
			<a class="btn" href={resolve('/overview')}>Open the overview</a>
			<p class="hint">
				Signed in{data.allowOpen ? ' (local demo mode)' : ''} — your registry is one click away.
			</p>
		{:else if data.githubConfigured}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
			<a class="btn" href={githubHref}>
				<GitHubIcon />
				Sign in with GitHub
			</a>
			<p class="hint">
				Single-owner instance: sign-in is restricted to allow-listed GitHub accounts.
			</p>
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
			project jobs, synced from each machine by the CLI. Commands and output never leave the machine they
			run on.
		</p>
	</div>
	<div class="card">
		<h2>Cloud HTTP jobs</h2>
		<p>
			URLs fetched on a cron schedule by the <span class="mono">quartu-cron</span> Worker — with headers,
			timeouts and an expected body prefix when a ping needs to prove more than a 200.
		</p>
	</div>
	<div class="card">
		<h2>Runs &amp; machines</h2>
		<p>
			One overview for what is failing now, what is coming up, and which machines are online — the
			same picture from the web dashboard or <code>quartu status</code>.
		</p>
	</div>
</section>

<section class="card" aria-labelledby="getting-started">
	<h2 id="getting-started">Getting started</h2>
	<p>
		Create a machine token in Settings, then set up each machine once. After that,
		<code>quartu sync</code> keeps the registry current.
	</p>
	<pre
		class="output">quartu init --server https://your-quartu.example.com --token qt_... --name my-pc
quartu doctor
quartu sync</pre>
</section>
