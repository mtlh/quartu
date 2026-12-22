import { describe, expect, it } from 'vitest';
import { expandEnvVars, parseMachineConfig, parseProjectConfig } from '../src/config.js';

describe('expandEnvVars allowlist', () => {
	const env = { QUARTU_TOKEN: 'secret', QUARTU_REGION: 'eu', OTHER_SECRET: 'nope', PATH: '/bin' };

	it('expands ${QUARTU_*} only', () => {
		expect(expandEnvVars('t=${QUARTU_TOKEN}', env)).toBe('t=secret');
		expect(expandEnvVars('${OTHER_SECRET}', env)).toBe('${OTHER_SECRET}');
		expect(expandEnvVars('${PATH}', env)).toBe('${PATH}');
	});

	it('leaves unknown QUARTU_ vars as-is', () => {
		expect(expandEnvVars('${QUARTU_MISSING}', env)).toBe('${QUARTU_MISSING}');
	});

	it('does not expand bare $VAR forms', () => {
		expect(expandEnvVars('$QUARTU_TOKEN', env)).toBe('$QUARTU_TOKEN');
	});
});

describe('parseMachineConfig', () => {
	it('strips trailing slashes and expands token refs', () => {
		const cfg = parseMachineConfig(
			{ serverUrl: 'https://q.example.com/', token: '${QUARTU_TOKEN}', machineName: 'pc' },
			{ QUARTU_TOKEN: 'abc' }
		);
		expect(cfg.serverUrl).toBe('https://q.example.com');
		expect(cfg.token).toBe('abc');
	});

	it('rejects invalid configs', () => {
		expect(() => parseMachineConfig({ serverUrl: 'nope', token: '', machineName: '' })).toThrow(
			/Invalid machine config/
		);
	});
});

describe('parseProjectConfig', () => {
	it('parses project jobs', () => {
		const cfg = parseProjectConfig({
			jobs: [{ id: 'a', name: 'A', cron: '0 3 * * *', cmd: 'a.cmd' }]
		});
		expect(cfg.jobs[0]?.id).toBe('a');
		expect(cfg.jobs[0]?.jitterSeconds).toBeUndefined();
	});

	it('accepts jitterSeconds (or jitter alias) and rejects out-of-range values', () => {
		const cfg = parseProjectConfig({
			jobs: [
				{ id: 'a', name: 'A', cron: '0 3 * * *', cmd: 'a.cmd', jitterSeconds: 30 },
				{ id: 'b', name: 'B', cron: '0 3 * * *', cmd: 'b.cmd', jitter: 15 }
			]
		});
		expect(cfg.jobs[0]?.jitterSeconds).toBe(30);
		expect(cfg.jobs[1]?.jitter).toBe(15);
		expect(() =>
			parseProjectConfig({
				jobs: [{ id: 'a', name: 'A', cron: '0 3 * * *', cmd: 'a.cmd', jitterSeconds: 301 }]
			})
		).toThrow(/Invalid project config/);
	});
});
