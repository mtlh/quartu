import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	collectCloudflareJobs,
	extractCronsFromJsonConfig,
	extractWorkerNameFromJson,
	extractWorkerNameFromToml,
	jobsFromWranglerConfig,
	parseWranglerJsonc,
	parseWranglerTomlCrons
} from '../src/cloudflare.js';

const JSONC_WITH_COMMENTS = `{
	// leading line comment
	"name": "my-worker",
	"main": "src/index.ts",
	/* block comment
	   spanning lines */
	"vars": { "URL": "https://example.com/a//b" },
	"triggers": {
		"crons": [
			"0 * * * *", // hourly
			"*/15 9-17 * * 1-5",
		],
	},
}`;

const TOML_WITH_CRONS = `
name = "toml-worker"
main = "src/index.ts"

[other]
crons = ["99 99 * * *"]

[triggers]
crons = [
	"0 0 * * *",
	'30 4 * * 1',
]
`;

describe('parseWranglerJsonc', () => {
	it('strips line and block comments and trailing commas', () => {
		const parsed = parseWranglerJsonc(JSONC_WITH_COMMENTS) as Record<string, unknown>;
		expect(parsed.name).toBe('my-worker');
		expect(extractCronsFromJsonConfig(parsed)).toEqual(['0 * * * *', '*/15 9-17 * * 1-5']);
	});

	it('does not strip // inside strings', () => {
		const parsed = parseWranglerJsonc(JSONC_WITH_COMMENTS) as { vars: { URL: string } };
		expect(parsed.vars.URL).toBe('https://example.com/a//b');
	});

	it('throws on genuinely invalid JSON', () => {
		expect(() => parseWranglerJsonc('{ not json')).toThrow(/invalid wrangler JSON/);
	});
});

describe('parseWranglerTomlCrons', () => {
	it('extracts multiline crons under [triggers] with single/double quotes', () => {
		expect(parseWranglerTomlCrons(TOML_WITH_CRONS)).toEqual(['0 0 * * *', '30 4 * * 1']);
	});

	it('ignores crons outside [triggers]', () => {
		expect(parseWranglerTomlCrons(TOML_WITH_CRONS)).not.toContain('99 99 * * *');
	});

	it('returns [] when there is no [triggers] section', () => {
		expect(parseWranglerTomlCrons('name = "x"\nmain = "a.ts"\n')).toEqual([]);
	});
});

describe('worker name extraction', () => {
	it('reads top-level name from JSON and TOML', () => {
		expect(extractWorkerNameFromJson(parseWranglerJsonc(JSONC_WITH_COMMENTS))).toBe('my-worker');
		expect(extractWorkerNameFromToml(TOML_WITH_CRONS)).toBe('toml-worker');
	});

	it('falls back to the directory basename when name is absent', () => {
		const jobs = jobsFromWranglerConfig(
			'projects/nightly-worker/wrangler.jsonc',
			'{ "triggers": { "crons": ["0 2 * * *"] } }'
		);
		expect(jobs[0]?.name).toBe('nightly-worker');
		expect(jobs[0]?.nativeId).toBe('nightly-worker:0 2 * * *');
		const tomlJobs = jobsFromWranglerConfig(
			'projects/toml-fallback/wrangler.toml',
			'[triggers]\ncrons = ["0 5 * * *"]\n'
		);
		expect(tomlJobs[0]?.name).toBe('toml-fallback');
	});
});

describe('jobsFromWranglerConfig', () => {
	it('creates one cloud job per cron with correct nativeIds and fields', () => {
		const jobs = jobsFromWranglerConfig('workers/my-worker/wrangler.jsonc', JSONC_WITH_COMMENTS);
		expect(jobs).toEqual([
			{
				nativeId: 'my-worker:0 * * * *',
				name: 'my-worker',
				cronExpr: '0 * * * *',
				timezone: 'UTC',
				target: 'cloud',
				source: 'cloudflare',
				enabled: true
			},
			{
				nativeId: 'my-worker:*/15 9-17 * * 1-5',
				name: 'my-worker',
				cronExpr: '*/15 9-17 * * 1-5',
				timezone: 'UTC',
				target: 'cloud',
				source: 'cloudflare',
				enabled: true
			}
		]);
		const tomlJobs = jobsFromWranglerConfig('workers/x/wrangler.toml', TOML_WITH_CRONS);
		expect(tomlJobs.map((j) => j.nativeId)).toEqual([
			'toml-worker:0 0 * * *',
			'toml-worker:30 4 * * 1'
		]);
	});

	it('returns zero jobs for a config with no triggers', () => {
		expect(
			jobsFromWranglerConfig('w/wrangler.jsonc', '{ "name": "quiet", "main": "a.ts" }')
		).toEqual([]);
		expect(jobsFromWranglerConfig('w/wrangler.toml', 'name = "quiet"\nmain = "a.ts"\n')).toEqual(
			[]
		);
		expect(jobsFromWranglerConfig('w/wrangler.json', '{ "triggers": { "crons": [] } }')).toEqual(
			[]
		);
	});

	it('dedupes duplicate cron strings within one config', () => {
		const jobs = jobsFromWranglerConfig(
			'w/wrangler.toml',
			'name = "dup"\n[triggers]\ncrons = ["0 0 * * *", "0 0 * * *"]\n'
		);
		expect(jobs).toHaveLength(1);
	});
});

describe('collectCloudflareJobs (filesystem)', () => {
	it('finds wrangler configs recursively and skips node_modules', () => {
		const root = mkdtempSync(join(tmpdir(), 'quartu-cf-test-'));
		writeFileSync(
			join(root, 'wrangler.toml'),
			'name = "root-worker"\n[triggers]\ncrons = ["0 0 * * *"]\n'
		);
		mkdirSync(join(root, 'nested'), { recursive: true });
		writeFileSync(
			join(root, 'nested', 'wrangler.jsonc'),
			'{ "name": "nested", "triggers": { "crons": ["15 * * * *"] } }'
		);
		mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
		writeFileSync(
			join(root, 'node_modules', 'pkg', 'wrangler.toml'),
			'name = "skipped"\n[triggers]\ncrons = ["99 * * * *"]\n'
		);
		const { files, jobs } = collectCloudflareJobs([root]);
		expect(files).toHaveLength(2);
		// Files are processed in sorted-path order: nested/... sorts before wrangler.toml.
		expect(jobs.map((j) => j.nativeId)).toEqual(['nested:15 * * * *', 'root-worker:0 0 * * *']);
	});
});
