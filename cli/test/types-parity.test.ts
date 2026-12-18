import { describe, expect, it } from 'vitest';
import type { Job, Machine, Run, RunStats } from '../../src/lib/types.js';
import type { RegistryJob, RegistryMachine, RegistryRun, RegistryRunStats } from '../src/client.js';

/**
 * Compile-time wire-shape parity: the CLI mirrors the server's Job/Machine/
 * RunStats shapes by hand (separate package), so this file asserts at the
 * type level — checked by `npm --prefix cli run typecheck` — that the key
 * sets stay identical. Adding/renaming a field server-side without the CLI
 * mirror fails typecheck instead of drifting silently at runtime.
 */
type SameKeys<A, B> = keyof A extends keyof B ? (keyof B extends keyof A ? true : never) : never;

const jobKeysMatch: SameKeys<Job, RegistryJob> = true;
const machineKeysMatch: SameKeys<Machine, RegistryMachine> = true;
const runKeysMatch: SameKeys<Run, RegistryRun> = true;
const runStatsKeysMatch: SameKeys<RunStats, RegistryRunStats> = true;

describe('wire-shape key parity (compile-time assertions above)', () => {
	it('key sets match', () => {
		expect(jobKeysMatch).toBe(true);
		expect(machineKeysMatch).toBe(true);
		expect(runKeysMatch).toBe(true);
		expect(runStatsKeysMatch).toBe(true);
	});
});
