<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import { resolve } from '$app/paths';
	import { tick } from 'svelte';
	import { dateTimeAttr, formatDateTime } from '#lib/format';
	import { scrollAffordance } from '#lib/scroll-affordance';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let creatingToken = $state(false);
	let loggingOut = $state(false);
	let tokenBanner = $state<HTMLElement | null>(null);
	let tokenError = $state<HTMLElement | null>(null);

	function focusFeedback(el: HTMLElement | null) {
		if (!el) return;
		el.focus({ preventScroll: true });
		el.scrollIntoView({ block: 'center' });
	}

	const createToken: SubmitFunction = ({ cancel }) => {
		if (creatingToken) {
			cancel();
			return;
		}
		creatingToken = true;
		return async ({ update }) => {
			try {
				await update();
				await tick();
				focusFeedback(tokenBanner ?? tokenError);
			} finally {
				creatingToken = false;
			}
		};
	};

	const logout: SubmitFunction = ({ cancel }) => {
		if (loggingOut) {
			cancel();
			return;
		}
		loggingOut = true;
		return async ({ update }) => {
			try {
				await update();
			} finally {
				loggingOut = false;
			}
		};
	};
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
	<p class="banner" role="status" tabindex="-1" bind:this={tokenBanner}>
		<strong>New token created — copy it now, it won't be shown again:</strong><br />
		<span class="mono">{form.token}</span>
	</p>
{/if}
{#if form?.error}
	<p class="banner" role="alert" tabindex="-1" bind:this={tokenError}>{form.error}</p>
{/if}

<section class="card" aria-labelledby="machine-tokens">
	<h2 id="machine-tokens">Machine tokens</h2>
	<form method="POST" action="?/createToken" use:enhance={createToken} aria-busy={creatingToken}>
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
				<button class="btn" type="submit" disabled={creatingToken}>
					{creatingToken ? 'Creating…' : 'Create token'}
				</button>
			</div>
		</div>
	</form>

	{#if data.tokens.length > 0}
		<div class="table-scroll" use:scrollAffordance>
			<p class="table-scroll-hint" id="tokens-scroll-hint">Scroll sideways to see all columns</p>
			<!-- Scrollable regions must be keyboard-focusable. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-wrap" tabindex="0" role="region" aria-label="Machine tokens table">
				<table class="jobs jobs--spaced">
					<colgroup class="cg-tokens">
						<col /><col /><col />
					</colgroup>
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
										<time datetime={dateTimeAttr(t.lastUsedAt)}>
											{formatDateTime(t.lastUsedAt)}
										</time>
									{:else}
										never
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
	{/if}
</section>

<section class="card" aria-labelledby="registry-export">
	<h2 id="registry-export">Registry export</h2>
	<p class="hint">
		Versioned JSON backup of every job and machine. Header values, local commands and token hashes
		are never included (header names and command fingerprints only).
	</p>
	{#if data.mode === 'demo'}
		<p class="empty">Export needs D1.</p>
	{:else}
		<p>
			<a class="btn secondary" href={resolve('/settings/export')}>Download export (JSON)</a>
		</p>
	{/if}
</section>

<section class="card card--table" aria-labelledby="audit">
	<h2 id="audit">Audit trail</h2>
	<p class="hint">
		Recent registry mutations (secret-free: no header values, commands, output or tokens).
	</p>
	{#if data.auditEvents.length === 0}
		<p class="empty">No audit events recorded yet.</p>
	{:else}
		<div class="table-scroll" use:scrollAffordance>
			<p class="table-scroll-hint" id="audit-scroll-hint">Scroll sideways to see all columns</p>
			<!-- Scrollable regions must be keyboard-focusable. -->
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div class="table-wrap" tabindex="0" role="region" aria-label="Audit events table">
				<table class="jobs">
					<colgroup class="cg-audit">
						<col /><col /><col /><col />
					</colgroup>
					<caption class="visually-hidden">Recent audit events</caption>
					<thead>
						<tr>
							<th scope="col">When</th>
							<th scope="col">Actor</th>
							<th scope="col">Action</th>
							<th scope="col">Summary</th>
						</tr>
					</thead>
					<tbody>
						{#each data.auditEvents as e (e.id)}
							<tr>
								<td>
									<time datetime={dateTimeAttr(e.createdAt)}>{formatDateTime(e.createdAt)}</time>
								</td>
								<td>{e.actorKind}</td>
								<td class="mono">{e.action}</td>
								<td>{e.summary}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</div>
	{/if}
</section>

<section class="card" aria-labelledby="session">
	<h2 id="session">Session</h2>
	<form method="POST" action="?/logout" use:enhance={logout} aria-busy={loggingOut}>
		<button class="btn secondary" type="submit" disabled={loggingOut}>
			{loggingOut ? 'Logging out…' : 'Log out'}
		</button>
	</form>
	<p class="hint">
		CLI setup:
		<code>
			npx @mtlh/quartu init --server &lt;your-url&gt; --token &lt;token&gt; --from task-scheduler
		</code>
	</p>
</section>
