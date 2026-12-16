<script lang="ts">
	import { jobStatusBadge } from '#lib/status-code';
	import type { JobStatus } from '#lib/types';

	let {
		enabled = true,
		status,
		code = null
	}: { enabled?: boolean; status: JobStatus; code?: number | null } = $props();

	const badge = $derived(jobStatusBadge({ enabled, status, code }));
</script>

<span class="badge {badge.className}">{badge.label}</span>
