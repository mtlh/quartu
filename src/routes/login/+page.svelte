<script lang="ts">
	import { resolve } from '$app/paths';
	import GitHubIcon from '#lib/components/GitHubIcon.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const githubHref = $derived(resolve('/auth/github') + '?next=' + encodeURIComponent(data.next));
</script>

<svelte:head>
	<title>Quartu — sign in</title>
</svelte:head>

<h1 class="page-title">Sign in</h1>
<p class="subtitle">Sign in to your Quartu instance.</p>

{#if data.error}<p class="banner" role="alert">{data.error}</p>{/if}

{#if data.githubConfigured}
	<p>
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a class="btn" href={githubHref}>
			<GitHubIcon />
			Sign in with GitHub
		</a>
	</p>
{:else if !data.allowOpen}
	<p class="banner">
		GitHub OAuth is not configured on this instance. Set
		<code>QUARTU_GITHUB_CLIENT_ID</code>, <code>QUARTU_GITHUB_CLIENT_SECRET</code> and
		<code>QUARTU_ALLOWED_GITHUB_USERS</code> (see <code>.dev.vars.example</code>).
	</p>
{/if}
