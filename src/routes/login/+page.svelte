<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const githubHref = $derived(resolve('/auth/github') + '?next=' + encodeURIComponent(data.next));
</script>

<svelte:head>
	<title>Quartu — sign in</title>
</svelte:head>

<h1 class="page-title">Sign in</h1>
<p class="subtitle">Sign in to your Quartu instance.</p>

{#if data.error}<p class="banner">{data.error}</p>{/if}

{#if data.githubConfigured}
	<p>
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a class="btn" href={githubHref}> Sign in with GitHub </a>
	</p>
{:else if !data.allowOpen}
	<p class="banner">
		GitHub OAuth is not configured on this instance. Set
		<span class="mono">QUARTU_GITHUB_CLIENT_ID</span>,
		<span class="mono">QUARTU_GITHUB_CLIENT_SECRET</span> and
		<span class="mono">QUARTU_ALLOWED_GITHUB_USERS</span> (see
		<span class="mono">.dev.vars.example</span>).
	</p>
{/if}
