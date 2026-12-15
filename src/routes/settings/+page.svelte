<script lang="ts">
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<svelte:head>
	<title>Quartu — settings</title>
</svelte:head>

<h1 class="page-title">Settings</h1>
<p class="subtitle">
	Single-owner instance. Machine tokens authorise sync + run reports for one machine only — never
	remote execution.
</p>

{#if !data.ownerConfigured}
	<p class="banner">
		<strong>No owner token configured.</strong> The site is open. Set the
		<span class="mono">QUARTU_OWNER_TOKEN</span> secret (<span class="mono">
			wrangler secret put QUARTU_OWNER_TOKEN
		</span>) to require login.
	</p>
{/if}
{#if data.mode === 'demo'}
	<p class="banner">
		<strong>Demo / no database.</strong> Token creation needs D1: create it, replace the placeholder
		<span class="mono">database_id</span>
		in <span class="mono">wrangler.jsonc</span>, run
		<span class="mono">wrangler d1 migrations apply quartu --remote</span>.
	</p>
{/if}

{#if form?.token}
	<p class="banner">
		<strong>New token created — copy it now, it won't be shown again:</strong><br />
		<span class="mono">{form.token}</span>
	</p>
{/if}
{#if form?.error}<p class="banner">{form.error}</p>{/if}

<section class="card">
	<h2>Machine tokens</h2>
	<form method="POST" action="?/createToken">
		<label>
			Label
			<input class="text" name="label" placeholder="windows-pc" required />
		</label>
		{#if data.machines.length > 0}
			<label style="margin-left:0.75rem">
				Machine (optional)
				<select name="machineId" class="text" style="min-width:10rem">
					<option value="">(bind on first sync)</option>
					{#each data.machines as m (m.id)}<option value={m.id}>{m.name}</option>{/each}
				</select>
			</label>
		{/if}
		<button class="btn" type="submit" style="margin-left:0.75rem">Create token</button>
	</form>

	{#if data.tokens.length > 0}
		<table class="jobs" style="margin-top:1rem">
			<thead>
				<tr><th>Label</th><th>Created</th><th>Last used</th></tr>
			</thead>
			<tbody>
				{#each data.tokens as t (t.id)}
					<tr>
						<td>{t.label}</td>
						<td>{new Date(t.createdAt).toLocaleString()}</td>
						<td>{t.lastUsedAt ? new Date(t.lastUsedAt).toLocaleString() : 'never'}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</section>

<section class="card">
	<h2>Session</h2>
	<form method="POST" action="?/logout">
		<button class="btn secondary" type="submit">Log out</button>
	</form>
	<p class="muted" style="margin-top:0.75rem">
		CLI setup: <span class="mono">
			npx @mtlh/quartu init --server &lt;your-url&gt; --token &lt;token&gt; --from task-scheduler
		</span>
	</p>
</section>
