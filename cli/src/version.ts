/**
 * CLI version in its own dependency-free module so the entry point can print
 * `--version`/`--help` without loading config (Zod) or the API client.
 * Re-exported from config.ts for existing importers.
 */
export const CLI_VERSION = '0.1.0';
