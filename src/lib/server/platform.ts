import { env } from 'cloudflare:workers';

/**
 * SvelteKit 3 + adapter-cloudflare: bindings/secrets are exposed via the
 * `cloudflare:workers` module, NOT event.platform (removed).
 */
export interface QuartuEnv {
	DB?: D1Database;
	QUARTU_OWNER_TOKEN?: string;
	/** Optional webhook POSTed (JSON) when a job run fails. Set via `wrangler secret put`. */
	QUARTU_ALERT_WEBHOOK_URL?: string;
	/** Local-dev only: explicitly allow serving pages with no owner token. Never set in production. */
	QUARTU_ALLOW_OPEN?: string;
}

export function cloudflareEnv(): QuartuEnv {
	return env as QuartuEnv;
}

export function getDb(): D1Database | undefined {
	return cloudflareEnv().DB;
}
