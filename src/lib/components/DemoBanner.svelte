<script lang="ts">
	let { mode }: { mode: string } = $props();
</script>

{#if mode === 'demo'}
	<p class="banner">
		<strong>Demo data.</strong> No synced jobs found yet — bind D1, run migrations, then
		<code>npx @mtlh/quartu init</code> + <code>quartu sync</code> on your machine. See
		<code>docs/quartu-plan.md</code>.
	</p>
{/if}
