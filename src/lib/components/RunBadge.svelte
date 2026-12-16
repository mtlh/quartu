<script lang="ts">
	import { runStatusBadge } from '#lib/status-code';
	import type { Run } from '#lib/types';

	let { run }: { run: Pick<Run, 'exitCode' | 'httpStatusCode'> } = $props();

	const badge = $derived(runStatusBadge(run));
</script>

{#if badge}
	<span class="badge {badge.className}">{badge.label}</span>
{:else}
	—
{/if}
