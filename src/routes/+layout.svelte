<script lang="ts">
	import '../app.css';
	import { resolve } from '$app/paths';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutProps } from './$types';

	let { children, data }: LayoutProps = $props();

	const links = [
		{ href: '/', label: 'Overview' },
		{ href: '/local', label: 'Local' },
		{ href: '/cloud', label: 'Cloud' },
		{ href: '/runs', label: 'Runs' },
		{ href: '/settings', label: 'Settings' }
	] as const;
</script>

<svelte:head>
	<link rel="icon" href={favicon} type="image/svg+xml" />
	<title>Quartu — cron control plane</title>
</svelte:head>

<a class="skip-link" href="#main">Skip to content</a>

<div class="shell">
	<header class="topbar">
		<a class="brand" href={resolve('/')}>Quartu<span aria-hidden="true">.</span></a>
		<nav aria-label="Primary">
			{#each links as link (link.href)}
				<a
					href={resolve(link.href)}
					aria-current={data.path === link.href ||
					(link.href !== '/' && data.path.startsWith(link.href))
						? 'page'
						: undefined}
				>
					{link.label}
				</a>
			{/each}
		</nav>
	</header>

	<main id="main" tabindex="-1">
		{@render children()}
	</main>

	<footer class="site-footer">Quartu — cron control plane. Local jobs run on your machines.</footer>
</div>
