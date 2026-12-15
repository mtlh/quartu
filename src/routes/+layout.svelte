<script lang="ts">
	import '../app.css';
	import { beforeNavigate, onNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import favicon from '#lib/assets/favicon.svg';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	const links = [
		{ href: '/', label: 'Overview' },
		{ href: '/local', label: 'Local' },
		{ href: '/cloud', label: 'Cloud' },
		{ href: '/runs', label: 'Runs' },
		{ href: '/settings', label: 'Settings' }
	] as const;

	// Navigation-first feedback: the nav marker reacts to the click (or
	// back/forward) immediately, before the new page's data — and therefore
	// the URL — has committed. The URL and content then swap together once
	// the destination is ready, so a copied/shared link never points at a
	// page that isn't on screen yet, and a failed/aborted navigation rolls
	// the marker back to the page still showing.
	let pendingPath = $state<string | null>(null);
	const activePath = $derived(pendingPath ?? page.url.pathname);

	beforeNavigate(({ to, willUnload }) => {
		pendingPath = !willUnload && to ? to.url.pathname : null;
	});

	// No view transition on purpose: SvelteKit keeps the current page on
	// screen until the next one is ready (hover-preloading usually makes
	// that instant), so the swap is atomic — no blank flash, nothing to
	// mask. A cross-fade snapshot would also sit in the top layer and
	// swallow a second click made while it played.
	onNavigate((navigation) => {
		const target = navigation.to?.url.pathname ?? null;
		if (target) pendingPath = target;
		const clear = () => {
			if (pendingPath === target) pendingPath = null;
		};
		void navigation.complete.then(clear, clear);
	});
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
					aria-current={activePath === link.href ||
					(link.href !== '/' && activePath.startsWith(link.href))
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
