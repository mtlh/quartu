import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { stringifyValue } from '../../src/lib/text.js';
import { shutdownTelemetry } from '../../src/lib/telemetry.ts';

/**
 * Tests for the quartu-cron Worker (workers/cron/src/index.ts), run here
 * because the root Node runner cannot resolve the Worker's extensionless
 * src/lib imports — vitest can. This file is excluded from cli/tsconfig
 * typecheck (the Worker needs Cloudflare ambient types the CLI program
 * does not load); types are exercised by the Worker's own wrangler build.
 */
import {
	maybePruneOldRuns,
	parseRunRetentionDays,
	pruneOldRuns,
	RUN_RETENTION_BATCH_SIZE
} from '../../workers/cron/src/retention.js';

const INSERT_RUNS_SQL = 'INSERT INTO runs';

describe('Worker entrypoint exports only the handler', () => {
	it('exports no named values (workerd rejects non-handler exports)', async () => {
		const mod = await import('../../workers/cron/src/index.js');
		expect(Object.keys(mod)).toEqual(['default']);
	});
});

interface RecordedStmt {
	sql: string;
	binds: unknown[];
}

class FakeStmt {
	binds: unknown[] = [];
	constructor(
		private readonly db: FakeDb,
		readonly sql: string
	) {}
	bind(...args: unknown[]): this {
		this.binds = args;
		return this;
	}
	async run(): Promise<{ meta: { changes: number } }> {
		this.db.recorded.push({ sql: this.sql, binds: this.binds });
		return { meta: { changes: this.db.onRun(this.sql) } };
	}
	async all(): Promise<{ results: unknown[] }> {
		this.db.recorded.push({ sql: this.sql, binds: this.binds });
		return { results: this.db.onAll(this.sql, this.binds) };
	}
}

class FakeDb {
	recorded: RecordedStmt[] = [];
	/** changes reported by successive run() calls (queue; last value repeats). */
	runChanges: number[] = [0];
	failAuditInsert = false;
	dueJobs: unknown[] = [];
	recentRuns: unknown[] = [];

	prepare(sql: string): FakeStmt {
		return new FakeStmt(this, sql);
	}
	onRun(sql: string): number {
		if (sql.includes('audit_events')) {
			if (this.failAuditInsert) throw new Error('no such table: audit_events');
			return 1;
		}
		return this.runChanges.length > 1
			? (this.runChanges.shift() as number)
			: (this.runChanges[0] ?? 0);
	}
	onAll(sql: string, _binds: unknown[]): unknown[] {
		if (sql.includes('FROM jobs')) return this.dueJobs;
		if (sql.includes('FROM runs')) return this.recentRuns;
		return [];
	}
}

const asDb = (db: FakeDb) => db as unknown as D1Database;

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('parseRunRetentionDays', () => {
	it.each([
		[undefined, 90],
		['', 90],
		['   ', 90],
		['0', 0],
		['30', 30],
		['abc', 90],
		['-5', 90],
		['7.9', 7]
	])('parses %j -> %i', (raw, expected) => {
		expect(parseRunRetentionDays(raw)).toBe(expected);
	});
});

describe('pruneOldRuns', () => {
	it('is a no-op when retention is disabled (0 days)', async () => {
		const db = new FakeDb();
		await expect(pruneOldRuns(asDb(db), 0)).resolves.toBe(0);
		expect(db.recorded).toHaveLength(0);
	});

	it('deletes in bounded batches until a short batch, keeping the latest run per job in SQL', async () => {
		const db = new FakeDb();
		db.runChanges = [RUN_RETENTION_BATCH_SIZE, 12];
		const now = new Date('2026-12-15T03:00:00Z');
		const deleted = await pruneOldRuns(asDb(db), 90, now);
		expect(deleted).toBe(RUN_RETENTION_BATCH_SIZE + 12);

		const deletes = db.recorded.filter((r) => r.sql.includes('DELETE FROM runs'));
		expect(deletes).toHaveLength(2);
		for (const d of deletes) {
			expect(d.sql).toContain('newer.started_at > r.started_at'); // latest-run guard
			expect(d.binds[1]).toBe(RUN_RETENTION_BATCH_SIZE);
			// cutoff = now - 90 days
			expect(d.binds[0]).toBe(new Date(now.getTime() - 90 * 86_400_000).toISOString());
		}
		// secret-free audit row written after a productive prune
		expect(
			db.recorded.some(
				(r) => r.sql.includes('audit_events') && r.binds.includes('runs.retention_pruned')
			)
		).toBe(true);
	});

	it('swallows audit-insert failures (best-effort) and still reports deletions', async () => {
		const db = new FakeDb();
		db.runChanges = [3];
		db.failAuditInsert = true;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await expect(pruneOldRuns(asDb(db), 90, new Date())).resolves.toBe(3);
	});
});

describe('maybePruneOldRuns', () => {
	it('only prunes on the hour', async () => {
		const db = new FakeDb();
		const offHour = new Date('2026-12-15T03:30:00Z');
		await expect(maybePruneOldRuns({ DB: asDb(db) }, offHour)).resolves.toBe(0);
		expect(db.recorded).toHaveLength(0);
	});

	it('prunes on the hour', async () => {
		const db = new FakeDb();
		db.runChanges = [2];
		const onHour = new Date('2026-12-15T03:00:00Z');
		await expect(maybePruneOldRuns({ DB: asDb(db) }, onHour)).resolves.toBe(2);
	});
});

describe('scheduled firing (runDue via the default export)', () => {
	const job = {
		id: 'job-1',
		name: 'health-ping',
		url: 'https://example.com/healthz',
		cron_expr: '* * * * *',
		timezone: 'UTC',
		headers: JSON.stringify({ 'X-Cron-Secret': 's3cret' }),
		timeout_ms: 5000,
		expect_body_prefix: null,
		method: 'POST',
		body: '{"a":1}',
		expected_status: null
	};

	async function runScheduled(db: FakeDb, envExtra: Record<string, string> = {}) {
		const worker = (await import('../../workers/cron/src/index.js')).default;
		const waits: Promise<unknown>[] = [];
		const ctx = {
			waitUntil: (p: Promise<unknown>) => {
				waits.push(p);
			}
		};
		worker.scheduled({} as never, { DB: asDb(db), ...envExtra }, ctx as never);
		await Promise.allSettled(waits);
	}

	it('fires a due job, records the run and updates last status', async () => {
		const db = new FakeDb();
		db.dueJobs = [job];
		const fetchMock = vi.fn(async () => new Response('progress-ok', { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);

		await runScheduled(db);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('https://example.com/healthz');
		expect(init.method).toBe('POST');
		expect(init.body).toBe('{"a":1}');
		expect(init.headers).toMatchObject({ 'X-Cron-Secret': 's3cret' });

		const insert = db.recorded.find((r) => r.sql.includes(INSERT_RUNS_SQL));
		expect(insert).toBeDefined();
		expect(insert?.binds[4]).toBe(0); // exit code
		expect(insert?.binds[5]).toBe(200); // http_status_code
		expect(String(insert?.binds[6])).toContain('HTTP 200'); // stdout (trigger is a SQL literal)
		expect(String(insert?.binds[6])).toContain('progress-ok');
		const update = db.recorded.find((r) => r.sql.includes('UPDATE jobs'));
		expect(update?.binds[1]).toBe('ok');
	});

	it('marks a status mismatch failed and sends the alert webhook (secret-free payload)', async () => {
		const db = new FakeDb();
		db.dueJobs = [{ ...job, expected_status: 201 }];
		const fetchMock = vi.fn(async (url: string) =>
			url.includes('hooks.example.test')
				? new Response(null, { status: 200 })
				: new Response('nope', { status: 200 })
		);
		vi.stubGlobal('fetch', fetchMock);

		await runScheduled(db, { QUARTU_ALERT_WEBHOOK_URL: 'https://hooks.example.test/alert' });

		const insert = db.recorded.find((r) => r.sql.includes(INSERT_RUNS_SQL));
		expect(insert?.binds[4]).toBe(1);
		expect(String(insert?.binds[7])).toContain('expected 201'); // stderr
		const alertCall = fetchMock.mock.calls.find(([u]) =>
			u.includes('hooks.example.test')
		) as unknown as [string, RequestInit] | undefined;
		expect(alertCall).toBeDefined();
		const payload = stringifyValue(alertCall?.[1].body ?? '');
		expect(payload).toContain('health-ping');
		expect(payload).not.toContain('s3cret');
		expect(payload).not.toContain('{"a":1}');
	});

	it('enforces an expected body prefix', async () => {
		const db = new FakeDb();
		db.dueJobs = [{ ...job, expect_body_prefix: 'DONE' }];
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('still running', { status: 200 }))
		);
		await runScheduled(db);
		const insert = db.recorded.find((r) => r.sql.includes(INSERT_RUNS_SQL));
		expect(insert?.binds[4]).toBe(1);
		expect(String(insert?.binds[7])).toContain('expected body to start with'); // stderr
	});

	it('sends no headers when the stored headers JSON is malformed', async () => {
		const db = new FakeDb();
		db.dueJobs = [{ ...job, headers: '{not json', method: 'GET', body: null }];
		const fetchMock = vi.fn(async () => new Response('', { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		await runScheduled(db);
		const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
		expect(init.headers).toEqual({});
		expect(init.body).toBeUndefined();
	});

	it('skips a job whose latest run already fired this wall-clock minute (DST dedupe)', async () => {
		const db = new FakeDb();
		db.dueJobs = [job];
		db.recentRuns = [{ started_at: new Date().toISOString() }];
		const fetchMock = vi.fn(async () => new Response('x', { status: 200 }));
		vi.stubGlobal('fetch', fetchMock);
		await runScheduled(db);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('marks the fetch span successful when an explicit expected status matches a 4xx response', async () => {
		const requests: string[] = [];
		const server = createServer((req, res) => {
			const chunks: Buffer[] = [];
			req.on('data', (chunk: Buffer) => chunks.push(chunk));
			req.on('end', () => {
				requests.push(Buffer.concat(chunks).toString('utf8'));
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end('{}');
			});
		});
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const address = server.address();
		if (!address || typeof address === 'string') throw new Error('no port');
		const realFetch = globalThis.fetch;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.startsWith(`http://127.0.0.1:${address.port}`)) return realFetch(input, init);
				return new Response('missing', { status: 404 });
			})
		);
		try {
			const db = new FakeDb();
			db.dueJobs = [{ ...job, expected_status: 404 }];
			await runScheduled(db, {
				OTEL_SERVICE_NAME: 'quartu-cron-test',
				OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${address.port}/v1/traces`,
				OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
				OTEL_TRACES_SAMPLER: 'always_on',
				OTEL_BSP_SCHEDULE_DELAY: '60000'
			});
			const deadline = Date.now() + 2000;
			while (requests.length === 0 && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
			expect(requests.length).toBe(1);
			const payload = JSON.parse(requests[0]) as {
				resourceSpans: Array<{
					scopeSpans: Array<{ spans: Array<{ name: string; status: { code: number } }> }>;
				}>;
			};
			const spans = payload.resourceSpans.flatMap((rs) => rs.scopeSpans.flatMap((ss) => ss.spans));
			const fetchSpan = spans.find((span) => span.name === 'quartu.http_job.fetch');
			expect(fetchSpan).toBeDefined();
			expect(fetchSpan?.status.code).toBe(1);
			const insert = db.recorded.find((r) => r.sql.includes(INSERT_RUNS_SQL));
			expect(insert?.binds[4]).toBe(0);
		} finally {
			await shutdownTelemetry();
			await new Promise<void>((resolve) =>
				server.close(() => {
					resolve();
				})
			);
			server.closeAllConnections();
		}
	});
});
