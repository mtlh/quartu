<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	const status = $derived(page.status);
	// error() messages are safe to show for 4xx (SvelteKit already strips
	// 5xx messages in production); fall back to generic copy otherwise.
	const message = $derived(
		status === 404
			? (page.error?.message ?? 'This page does not exist.')
			: status < 500
				? (page.error?.message ?? 'Something was wrong with that request.')
				: 'Something went wrong on our side. Please try again.'
	);
</script>

<svelte:head>
	<title>{status} — Quartu</title>
</svelte:head>

<h1 class="page-title">{status}</h1>
<p class="subtitle">{message}</p>
<p class="btn-row">
	<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
	<a class="btn" href={resolve('/overview')}>Go to overview</a>
	<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
	<a class="btn secondary" href={resolve('/')}>Home</a>
</p>
