<script lang="ts">
	import { enhance } from '$app/forms';
	import { dateTimeAttr, formatDateTime } from '#lib/format';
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

{#if !data.githubConfigured}
	<p class="banner">
		<strong>GitHub OAuth not configured.</strong> Sign-in is unavailable (local demo mode via
		<code>QUARTU_ALLOW_OPEN</code> may be active). Set the
		<code>QUARTU_GITHUB_*</code> secrets — see <code>.dev.vars.example</code>.
	</p>
{/if}
{#if data.mode === 'demo'}
	<p class="banner">
		<strong>Demo / no database.</strong> Token creation needs D1: run
		<code>wrangler d1 migrations apply quartu --remote</code>.
	</p>
{/if}

{#if form?.token}
	<p class="banner" role="status">
		<strong>New token created — copy it now, it won't be shown again:</strong><br />
		<span class="mono">{form.token}</span>
	</p>
{/if}
{#if form?.error}<p class="banner" role="alert">{form.error}</p>{/if}

<section class="card" aria-labelledby="machine-tokens">
	<h2 id="machine-tokens">Machine tokens</h2>
	<form method="POST" action="?/createToken" use:enhance>
		<div class="form-grid">
			<label class="field" for="token-label">
				Label
				<input
					class="text"
					id="token-label"
					name="label"
					placeholder="windows-pc"
					autocomplete="off"
					required
				/>
			</label>
			{#if data.machines.length > 0}
				<label class="field" for="token-machine">
					Machine (optional)
					<select class="text" id="token-machine" name="machineId">
						<option value="">(bind on first sync)</option>
						{#each data.machines as m (m.id)}<option value={m.id}>{m.name}</option>{/each}
					</select>
				</label>
			{/if}
			<div class="form-actions">
				<button class="btn" type="submit">Create token</button>
			</div>
		</div>
	</form>

	{#if data.tokens.length > 0}
		<!-- Scrollable regions must be keyboard-focusable. -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div class="table-wrap" tabindex="0" role="region" aria-label="Machine tokens">
			<table class="jobs jobs--spaced">
				<caption class="visually-hidden">Machine tokens</caption>
				<thead>
					<tr>
						<th scope="col">Label</th>
						<th scope="col">Created</th>
						<th scope="col">Last used</th>
					</tr>
				</thead>
				<tbody>
					{#each data.tokens as t (t.id)}
						<tr>
							<td>{t.label}</td>
							<td>
								<time datetime={dateTimeAttr(t.createdAt)}>{formatDateTime(t.createdAt)}</time>
							</td>
							<td>
								{#if t.lastUsedAt}
									<time datetime={dateTimeAttr(t.lastUsedAt)}>{formatDateTime(t.lastUsedAt)}</time>
								{:else}
									never
								{/if}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</section>

<section class="card" aria-labelledby="session">
	<h2 id="session">Session</h2>
	<form method="POST" action="?/logout" use:enhance>
		<button class="btn secondary" type="submit">Log out</button>
	</form>
	<p class="hint">
		CLI setup:
		<code>
			npx @mtlh/quartu init --server &lt;your-url&gt; --token &lt;token&gt; --from task-scheduler
		</code>
	</p>
</section>
