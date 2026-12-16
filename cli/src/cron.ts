/**
 * CLI cron entry point: re-exports the canonical parser in
 * src/lib/cron-parse.ts (the same cross-package import the cron Worker and
 * the http-job tests already use), so CLI-side validation/normalisation
 * can never drift from the server dialect. The CLI only needs parsing, so
 * it imports the parser module directly — the matcher/preview code in
 * src/lib/cron-schedule.ts stays out of the CLI bundle. tsup bundles the
 * parser into dist; the published package stays self-contained
 * (files: dist only).
 */
export {
	CRON_ALIASES,
	cronValidationError,
	isValidCron,
	isValidTimeZone,
	normalizeCronExpr
} from '../../src/lib/cron-parse.js';
