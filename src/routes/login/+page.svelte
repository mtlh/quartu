<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Quartu — sign in</title>
</svelte:head>

<h1 class="page-title">Sign in</h1>
<p class="subtitle">Enter the owner token (<span class="mono">QUARTU_OWNER_TOKEN</span>).</p>

{#if form?.error}<p class="banner">{form.error}</p>{/if}

<form method="POST">
	<input type="hidden" name="next" value={data.next} />
	<label>
		Owner token
		<input class="text" type="password" name="token" autocomplete="current-password" required />
	</label>
	<button class="btn" type="submit" style="margin-left:0.75rem">Sign in</button>
</form>
