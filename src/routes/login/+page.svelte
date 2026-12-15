<script lang="ts">
	import { resolve } from '$app/paths';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const githubHref = $derived(resolve('/auth/github') + '?next=' + encodeURIComponent(data.next));
</script>

<svelte:head>
	<title>Quartu — sign in</title>
</svelte:head>

<h1 class="page-title">Sign in</h1>
<p class="subtitle">Sign in to your Quartu instance.</p>

{#if data.error}<p class="banner">{data.error}</p>{/if}
{#if form?.error}<p class="banner">{form.error}</p>{/if}

{#if data.githubConfigured}
	<p>
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a class="btn" href={githubHref}> Sign in with GitHub </a>
	</p>
	<p class="muted">or use the owner token (break-glass):</p>
{/if}

<form method="POST">
	<input type="hidden" name="next" value={data.next} />
	<label>
		Owner token
		<input class="text" type="password" name="token" autocomplete="current-password" required />
	</label>
	<button class="btn secondary" type="submit" style="margin-left:0.75rem">Sign in</button>
</form>
