import { env } from 'cloudflare:workers';

/**
 * SvelteKit 3 + adapter-cloudflare: bindings/secrets are exposed via the
 * `cloudflare:workers` module, NOT event.platform (removed).
 */
export interface QuartuEnv {
	DB?: D1Database;
	QUARTU_GITHUB_CLIENT_ID?: string;
	QUARTU_GITHUB_CLIENT_SECRET?: string;
	/** Comma-separated GitHub usernames allowed to sign in (case-insensitive). */
	QUARTU_ALLOWED_GITHUB_USERS?: string;
	/** Optional webhook POSTed (JSON) when a job run fails. Set via `wrangler secret put`. */
	QUARTU_ALERT_WEBHOOK_URL?: string;
	/** Local-dev only: serve pages without GitHub OAuth sign-in. Never set in production. */
	QUARTU_ALLOW_OPEN?: string;
	/**
	 * Standard OTEL_* env vars (e.g. OTEL_EXPORTER_OTLP_TRACES_ENDPOINT,
	 * OTEL_EXPORTER_OTLP_HEADERS) are read lazily by the telemetry module.
	 * Secrets stay server-side in Worker bindings; never import telemetry in
	 * client code.
	 */
	[key: string]: unknown;
}

export function cloudflareEnv(): QuartuEnv {
	return env as unknown as QuartuEnv;
}

export function getDb(): D1Database | undefined {
	return cloudflareEnv().DB;
}
