export interface Env {
	DB: D1Database;
	QUARTU_ALERT_WEBHOOK_URL?: string;
	/**
	 * Run-retention window in days for the hourly cleanup. Unset/invalid → 90;
	 * "0" disables cleanup entirely. Set via wrangler vars/secrets.
	 */
	QUARTU_RUN_RETENTION_DAYS?: string;
	/** Standard OTEL_* tracing env vars are read lazily by the telemetry core. */
	[key: string]: unknown;
}
