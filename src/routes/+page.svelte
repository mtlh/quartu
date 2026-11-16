<script lang="ts">
	import logo from '#lib/assets/favicon.svg';

	let { data } = $props();

	let count = $state(0);
</script>

<svelte:head>
	<title>Quartu</title>
	<meta name="description" content="A SvelteKit starter deployed on Cloudflare Workers" />
</svelte:head>

<main>
	<img class="logo" src={logo} alt="Svelte logo" width="96" height="115" />

	<h1>Welcome to SvelteKit</h1>
	<p class="subtitle">On Cloudflare Workers</p>

	<button onclick={() => (count += 5)}>Click me: {count}</button>

	<p class="api">
		<span class="dot" aria-hidden="true"></span>
		{data.message}
	</p>

	<p class="hint">
		Edit <code>src/routes/+page.svelte</code> to get started.
	</p>
</main>

<style>
	main {
		width: min(100% - 2rem, 40rem);
		padding: 3rem 2rem;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1rem;
		text-align: center;
		background: var(--card);
		border: 1px solid var(--border);
		border-radius: 1.5rem;
		box-shadow: 0 1.5rem 4rem rgb(0 0 0 / 8%);
	}

	.logo {
		height: auto;
		filter: drop-shadow(0 0.75rem 1.5rem rgb(255 62 0 / 25%));
	}

	h1 {
		margin: 0.5rem 0 0;
		font-size: clamp(2rem, 5vw, 2.75rem);
		letter-spacing: -0.03em;
	}

	.subtitle {
		margin: 0;
		font-size: 1.125rem;
		color: var(--muted);
	}

	button {
		margin-top: 1rem;
		padding: 0.75rem 1.5rem;
		font: inherit;
		font-weight: 600;
		color: white;
		background: var(--brand);
		border: 0;
		border-radius: 999px;
		cursor: pointer;
		transition:
			transform 120ms ease,
			background 120ms ease;
	}

	button:hover {
		background: var(--brand-hover);
	}

	button:active {
		transform: scale(0.97);
	}

	.api {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin: 1rem 0 0;
		padding: 0.5rem 0.875rem;
		font-size: 0.875rem;
		color: var(--muted);
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 999px;
	}

	.dot {
		width: 0.5rem;
		height: 0.5rem;
		border-radius: 50%;
		background: #22c55e;
	}

	.hint {
		margin: 0.5rem 0 0;
		font-size: 0.875rem;
		color: var(--muted);
	}

	code {
		padding: 0.125rem 0.375rem;
		font-size: 0.8125rem;
		background: var(--bg);
		border: 1px solid var(--border);
		border-radius: 0.375rem;
	}
</style>
