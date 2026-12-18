import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import {
	buildTelemetryConfig,
	collectTelemetryEnv,
	filterTraceSpans,
	isLowValueSpan,
	isTelemetryActive,
	isTelemetryConfigured,
	parseOtlpHeaders,
	parseResourceAttributes,
	parseTraceparent,
	sanitizeSpanAttributes,
	sanitizeSpanName,
	sanitizeSpanRecord,
	sanitizeSpanStatus,
	sanitizeUrlValue,
	SPAN_KIND,
	SPAN_STATUS,
	startTelemetry,
	TraceGroupProcessor,
	withSpan,
	type Attributes,
	type SpanQualityInput,
	type SpanRecord
} from './telemetry.ts';

const TRACE_ENDPOINT = 'https://pulse.example.test/v1/traces';
const SERVICE_NAME = 'quartu-api';
const SYNC_PATH = '/api/v1/sync';
const BEARER_SECRET = 'Bearer secret';
const GET_SYNC_SPAN = 'GET /api/v1/sync';
const MIDDLEWARE_SPAN = 'middleware GET';
const FAILING_SPAN = 'quartu.failing_operation';

async function closeServer(server: Server): Promise<void> {
	await new Promise<void>((resolve) => {
		server.close(() => {
			resolve();
		});
		server.closeAllConnections();
	});
}

async function listen(server: Server): Promise<number> {
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const address = server.address();
	assert.ok(address && typeof address !== 'string');
	return address.port;
}

function qualitySpan(
	name: string,
	attributes: Attributes,
	statusCode = 0,
	kind?: number
): SpanQualityInput {
	return { name, attributes, status: { code: statusCode }, kind };
}

function traceSpan(
	overrides: Partial<SpanRecord> & { traceId: string; spanId: string }
): SpanRecord {
	return {
		parentSpanId: null,
		name: 'span',
		kind: SPAN_KIND.INTERNAL,
		startUnixNano: '1700000000000000000',
		endUnixNano: '1700000000001000000',
		status: { code: SPAN_STATUS.UNSET },
		attributes: {},
		...overrides
	};
}

test('is disabled and zero-overhead without an OTLP traces endpoint', async () => {
	assert.equal(buildTelemetryConfig({}), null);
	assert.equal(isTelemetryConfigured({}), false);
	assert.equal(isTelemetryActive(), false);

	const handle = startTelemetry({});
	assert.equal(handle.enabled, false);
	assert.equal(
		withSpan('noop', {}, () => 42),
		42
	);
	await handle.flush();
	await handle.shutdown();
});

test('honours OTEL_SDK_DISABLED and rejects non-JSON protocols', () => {
	const warnings: string[] = [];
	const originalWarn = console.warn;
	console.warn = (...args: unknown[]) => {
		warnings.push(args.map(String).join(' '));
	};
	try {
		const endpoint = 'https://pulse-trace.example.test/v1/traces';
		assert.equal(
			buildTelemetryConfig({
				OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: endpoint,
				OTEL_SDK_DISABLED: 'true'
			}),
			null
		);
		assert.equal(
			buildTelemetryConfig({
				OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: endpoint,
				OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf'
			}),
			null
		);
		assert.equal(warnings.length, 1);
	} finally {
		console.warn = originalWarn;
	}
});

test('builds service resource, headers, compression, sampler and batch config', () => {
	const config = buildTelemetryConfig({
		OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: TRACE_ENDPOINT,
		OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
		OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Bearer test-key,X-Env=base',
		OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'X-Env=traces',
		OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip',
		OTEL_SERVICE_NAME: SERVICE_NAME,
		OTEL_RESOURCE_ATTRIBUTES:
			'deployment.environment=staging,service.version=1.2.3,user.email=leak%40example.test,host.name=secret-host',
		OTEL_TRACES_SAMPLER: 'parentbased_traceidratio',
		OTEL_TRACES_SAMPLER_ARG: '0.25',
		OTEL_BSP_MAX_QUEUE_SIZE: '100',
		OTEL_BSP_MAX_EXPORT_BATCH_SIZE: '500',
		OTEL_BSP_SCHEDULE_DELAY: '2500',
		OTEL_BSP_EXPORT_TIMEOUT: '9000'
	});
	assert.ok(config);
	assert.equal(config.serviceName, SERVICE_NAME);
	assert.equal(config.serviceVersion, '1.2.3');
	assert.deepEqual(config.resourceAttributes, {
		'deployment.environment': 'staging',
		'service.version': '1.2.3',
		'service.name': SERVICE_NAME
	});
	assert.equal(config.endpoint, TRACE_ENDPOINT);
	assert.deepEqual(config.headers, { Authorization: 'Bearer test-key', 'X-Env': 'traces' });
	assert.equal(config.compression, 'gzip');
	assert.deepEqual(config.sampler, { type: 'parentbased_traceidratio', ratio: 0.25 });
	assert.equal(config.batch.maxQueueSize, 100);
	assert.equal(config.batch.maxExportBatchSize, 100);
	assert.equal(config.batch.scheduledDelayMillis, 2500);
	assert.equal(config.batch.exportTimeoutMillis, 9000);
});

test('defaults service name to quartu and parses helpers safely', () => {
	const config = buildTelemetryConfig({
		OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: TRACE_ENDPOINT
	});
	assert.ok(config);
	assert.equal(config.serviceName, 'quartu');
	assert.equal(config.compression, 'none');
	assert.equal(config.sampler.type, 'parentbased_always_on');
	assert.deepEqual(parseOtlpHeaders({ OTEL_EXPORTER_OTLP_HEADERS: 'not-a-pair,=empty,A=1' }), {
		A: '1'
	});
	assert.deepEqual(
		parseResourceAttributes({
			OTEL_RESOURCE_ATTRIBUTES: 'service.name=from-attrs,secret.value=%ZZ'
		}),
		{ 'service.name': 'from-attrs' }
	);
	assert.deepEqual(
		collectTelemetryEnv({
			OTEL_SERVICE_NAME: 'quartu',
			OTEL_TRACES_SAMPLER_ARG: '0.5',
			DB: { binding: true },
			OTHER: 'ignored'
		}),
		{ OTEL_SERVICE_NAME: 'quartu', OTEL_TRACES_SAMPLER_ARG: '0.5' }
	);
	assert.deepEqual(parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'), {
		traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
		spanId: '00f067aa0ba902b7',
		traceFlags: 1
	});
	assert.equal(parseTraceparent('00-00000000000000000000000000000000-00f067aa0ba902b7-01'), null);
	assert.equal(parseTraceparent('not-a-traceparent'), null);
});

test('keeps safe quartu job identity attributes', () => {
	const attrs = sanitizeSpanAttributes({
		'quartu.job_id': 'job-123',
		'quartu.job_name': 'Nightly backup',
		'quartu.unknown': 'drop'
	});
	assert.deepEqual(attrs, {
		'quartu.job_id': 'job-123',
		'quartu.job_name': 'Nightly backup'
	});
});

test('redacts sensitive attributes, URLs, span names and status messages', () => {
	const attrs = sanitizeSpanAttributes({
		'http.request.method': 'GET',
		'http.route': SYNC_PATH,
		'http.target': '/api/v1/sync?q=personal%20name&token=abc',
		'http.url': 'https://alice:password@example.test:8443/v1/finance/search?q=personal#frag',
		'url.full': 'https://example.test/chart/AAPL?period1=1',
		authorization: BEARER_SECRET,
		'http.request.header.authorization': BEARER_SECRET,
		'http.request.header.cookie': 'quartu_session=secret',
		cookie: 'secret',
		'http.request.body': '{"password":"hunter2"}',
		'db.statement': "select * from jobs where user_id = 'u1'",
		'db.query.parameter.0': 'u1',
		'user.email': 'alice@example.test',
		'user.id': 'user_123',
		'next.route': '/api/search',
		'quartu.provider': 'github',
		'error.type': 'TypeError',
		'array.safe': ['a'],
		'http.response.status_code': 200
	});
	assert.deepEqual(attrs, {
		'http.request.method': 'GET',
		'http.route': SYNC_PATH,
		'http.target': SYNC_PATH,
		'http.url': 'https://example.test:8443/v1/finance/search',
		'url.full': 'https://example.test/chart/AAPL',
		'next.route': '/api/search',
		'quartu.provider': 'github',
		'error.type': 'TypeError',
		'http.response.status_code': 200
	});
	assert.equal(
		sanitizeUrlValue('postgres://user:pass@db.example.test:5432/app?sslmode=require'),
		'postgres://db.example.test:5432/app'
	);
	assert.equal(
		sanitizeSpanName('fetch GET https://query.example.test/v8/chart/AAPL?period1=1&crumb=secret'),
		'fetch GET https://query.example.test/v8/chart/AAPL'
	);
	assert.equal(sanitizeSpanName('GET /api/v1/sync?q=personal'), GET_SYNC_SPAN);
	assert.equal(sanitizeSpanName('   '), '(unnamed)');
	assert.deepEqual(sanitizeSpanStatus({ code: 2, message: "SQL error near 'jobs'" }), { code: 2 });

	const record = sanitizeSpanRecord(
		traceSpan({
			traceId: 'a'.repeat(32),
			spanId: 'b'.repeat(16),
			name: 'GET /api/v1/sync?token=secret',
			attributes: { authorization: BEARER_SECRET, 'quartu.operation': 'sync' },
			status: { code: 2, message: 'secret status message' },
			events: [{ name: 'exception', attributes: { 'exception.message': 'secret' } }],
			links: [{ context: { traceId: 'c'.repeat(32) } }]
		})
	);
	assert.equal(record.name, GET_SYNC_SPAN);
	assert.deepEqual(record.status, { code: 2 });
	assert.deepEqual(record.events, []);
	assert.deepEqual(record.links, []);
	assert.deepEqual(record.attributes, { 'quartu.operation': 'sync' });
});

test('filters low-value lifecycle/proxy spans and keeps failures and app work', () => {
	const bootstrapTypes: Array<[string, string]> = [
		['register instrumentation', 'Instrumentation.register'],
		['load route module', 'RouteModule.prepare'],
		['bootstrap', 'SvelteKit.bootstrap'],
		['cold start', 'Cloudflare.cold_start'],
		['load module', 'sveltekit.module.load'],
		['resolve route', 'SvelteKit.route.resolve']
	];
	for (const [name, type] of bootstrapTypes) {
		const candidate = qualitySpan(name, { 'sveltekit.span_type': type });
		assert.equal(isLowValueSpan(candidate), true, `${type} should be dropped`);
	}

	const noisyTrace = [
		qualitySpan('GET', {
			'http.request.method': 'GET',
			'sveltekit.span_type': 'SvelteKit.request'
		}),
		qualitySpan(MIDDLEWARE_SPAN, {
			'http.request.method': 'GET',
			'sveltekit.span_type': 'Middleware.execute'
		}),
		qualitySpan('GET', {
			'http.request.method': 'GET',
			'http.response.status_code': 200,
			'sveltekit.span_type': 'Cloudflare.fetch'
		}),
		qualitySpan('prepare route module', { 'sveltekit.span_type': 'SvelteKit.route.prepare' }),
		qualitySpan(
			'GET /static/proxy-noise?x=1',
			{ 'http.request.method': 'GET' },
			0,
			SPAN_KIND.SERVER
		),
		qualitySpan('proxy', { 'http.request.method': 'GET' })
	];
	assert.deepEqual(filterTraceSpans(noisyTrace), []);

	const routeSpan = qualitySpan(
		'POST /api/v1/sync',
		{
			'http.request.method': 'POST',
			'http.route': SYNC_PATH,
			'http.response.status_code': 200,
			'next.route': SYNC_PATH,
			'sveltekit.span_type': 'SvelteKit.handle'
		},
		0,
		SPAN_KIND.SERVER
	);
	const renderSpan = qualitySpan('render route /overview', {
		'http.route': '/overview',
		'sveltekit.span_type': 'SvelteKit.render'
	});
	const handlerSpan = qualitySpan('executing handler /api/v1/sync', {
		'http.route': SYNC_PATH,
		'sveltekit.span_type': 'SvelteKit.handler'
	});
	const fetchSpan = qualitySpan('fetch GET https://api.github.com/user', {
		'http.method': 'GET',
		'http.status_code': 301,
		'sveltekit.span_type': 'SvelteKit.fetch'
	});
	const customSpan = qualitySpan('quartu.http_job.fetch', {
		'quartu.provider': 'http',
		'quartu.operation': 'fetch'
	});
	const errorFetch = qualitySpan(
		'fetch POST https://db.example.test/sql',
		{ 'http.method': 'POST', 'http.status_code': 500, 'sveltekit.span_type': 'SvelteKit.fetch' },
		SPAN_STATUS.ERROR
	);
	const routeLessFailure = qualitySpan(
		'GET',
		{
			'http.response.status_code': 500,
			'sveltekit.span_type': 'Cloudflare.fetch'
		},
		0,
		SPAN_KIND.SERVER
	);
	const failedBootstrap = qualitySpan(
		'prepare route module',
		{ 'error.type': 'TypeError', 'sveltekit.span_type': 'SvelteKit.route.prepare' },
		SPAN_STATUS.ERROR
	);

	const usefulTrace = [
		qualitySpan('GET', {
			'http.request.method': 'GET',
			'sveltekit.span_type': 'SvelteKit.request'
		}),
		qualitySpan(MIDDLEWARE_SPAN, { 'sveltekit.span_type': 'Middleware.execute' }),
		routeSpan,
		qualitySpan('bootstrap', { 'sveltekit.span_type': 'SvelteKit.bootstrap' }),
		renderSpan,
		handlerSpan,
		fetchSpan,
		customSpan,
		errorFetch,
		routeLessFailure,
		failedBootstrap
	];
	assert.deepEqual(filterTraceSpans(usefulTrace), [
		routeSpan,
		renderSpan,
		handlerSpan,
		fetchSpan,
		customSpan,
		errorFetch,
		routeLessFailure,
		failedBootstrap
	]);
});

test('groups complete traces, drops noise traces and never splits a trace across requests', async () => {
	const batches: SpanRecord[][] = [];
	const processor = new TraceGroupProcessor({
		maxExportBatchSize: 2,
		scheduledDelayMillis: 60_000,
		exportBatch: async (spans) => {
			batches.push(spans);
		}
	});
	const traceA = 'a'.repeat(32);
	const traceB = 'b'.repeat(32);
	const rootA = traceSpan({
		traceId: traceA,
		spanId: 'a000000000000001',
		name: GET_SYNC_SPAN,
		kind: SPAN_KIND.SERVER,
		attributes: { 'http.request.method': 'GET', 'http.route': SYNC_PATH },
		isLocalRoot: true
	});
	const childA1 = traceSpan({
		traceId: traceA,
		spanId: 'a000000000000002',
		parentSpanId: rootA.spanId,
		name: 'quartu.db.verify_token',
		attributes: { 'quartu.operation': 'verify_token' }
	});
	const childA2 = traceSpan({
		traceId: traceA,
		spanId: 'a000000000000003',
		parentSpanId: rootA.spanId,
		name: 'quartu.sync.apply',
		attributes: { 'quartu.operation': 'sync' }
	});
	const childA3 = traceSpan({
		traceId: traceA,
		spanId: 'a000000000000004',
		parentSpanId: rootA.spanId,
		name: 'quartu.db.verify_token2',
		attributes: { 'db.system': 'd1' }
	});

	// Children before root: nothing is exportable until the local root settles.
	processor.onEnd(childA1);
	processor.onEnd(childA2);
	processor.onEnd(childA3);
	await processor.flushReady();
	assert.equal(batches.length, 0);

	processor.onEnd(rootA);
	const rootB = traceSpan({
		traceId: traceB,
		spanId: 'b000000000000001',
		name: 'quartu.cron.http_job',
		kind: SPAN_KIND.SERVER,
		attributes: { 'quartu.operation': 'http_job' },
		isLocalRoot: true
	});
	const childB = traceSpan({
		traceId: traceB,
		spanId: 'b000000000000002',
		parentSpanId: rootB.spanId,
		name: 'quartu.http_job.fetch',
		kind: SPAN_KIND.CLIENT,
		attributes: { 'quartu.operation': 'fetch' }
	});
	processor.onEnd(childB);
	processor.onEnd(rootB);
	await processor.flushReady();

	// Trace A has 4 spans while max batch is 2; it must still be one request.
	assert.equal(batches.length, 2);
	const traceIdsPerBatch = batches.map((batch) => new Set(batch.map((span) => span.traceId)));
	for (const traceIds of traceIdsPerBatch) assert.equal(traceIds.size, 1);
	assert.deepEqual(
		batches.map((batch) => batch.length).sort((a, b) => a - b),
		[2, 4]
	);
	for (const batch of batches) {
		const traceId = batch[0]?.traceId;
		const expected = traceId === traceA ? 4 : 2;
		assert.equal(batch.length, expected);
	}

	// A late span for an already exported trace re-exports the full trace.
	const lateChild = traceSpan({
		traceId: traceA,
		spanId: 'a000000000000005',
		parentSpanId: rootA.spanId,
		name: 'quartu.late',
		attributes: { 'quartu.operation': 'late' }
	});
	processor.onEnd(lateChild);
	await processor.flushReady();
	const lastBatch = batches[batches.length - 1];
	assert.ok(lastBatch);
	assert.equal(lastBatch.length, 5);
	assert.ok(lastBatch.every((span) => span.traceId === traceA));

	// A noise-only trace is filtered to empty and never exported.
	const noiseBatches: SpanRecord[][] = [];
	const noiseProcessor = new TraceGroupProcessor({
		maxExportBatchSize: 16,
		scheduledDelayMillis: 60_000,
		exportBatch: async (spans) => {
			noiseBatches.push(spans);
		}
	});
	const noiseTrace = 'c'.repeat(32);
	noiseProcessor.onEnd(
		traceSpan({
			traceId: noiseTrace,
			spanId: 'c000000000000001',
			name: 'GET',
			kind: SPAN_KIND.SERVER,
			attributes: { 'http.request.method': 'GET' },
			isLocalRoot: true
		})
	);
	noiseProcessor.onEnd(
		traceSpan({
			traceId: noiseTrace,
			spanId: 'c000000000000002',
			parentSpanId: 'c000000000000001',
			name: MIDDLEWARE_SPAN,
			attributes: {}
		})
	);
	await noiseProcessor.flushReady();
	assert.deepEqual(noiseBatches, []);

	await processor.shutdown();
	await noiseProcessor.shutdown();
});

test('exports OTLP/HTTP JSON with gzip, resource attributes and redaction', async () => {
	const requests: Array<{ headers: Record<string, string | string[] | undefined>; body: Buffer }> =
		[];
	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => chunks.push(chunk));
		req.on('end', () => {
			requests.push({ headers: req.headers, body: Buffer.concat(chunks) });
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end('{}');
		});
	});
	const port = await listen(server);

	const handle = startTelemetry({
		OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${port}/v1/traces`,
		OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
		OTEL_EXPORTER_OTLP_HEADERS: 'Authorization=Bearer test-ingest-key',
		OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip',
		OTEL_SERVICE_NAME: 'quartu-test',
		OTEL_RESOURCE_ATTRIBUTES:
			'deployment.environment=test,service.version=9.9.9,user.email=drop%40example.test',
		OTEL_TRACES_SAMPLER: 'always_on',
		OTEL_BSP_SCHEDULE_DELAY: '60000',
		OTEL_BSP_MAX_EXPORT_BATCH_SIZE: '16'
	});

	try {
		assert.equal(handle.enabled, true);
		assert.equal(isTelemetryActive(), true);

		const result = await withSpan(
			'GET /api/v1/sync?q=personal-name',
			{
				'http.request.method': 'GET',
				'http.route': SYNC_PATH,
				'http.target': '/api/v1/sync?q=personal-name&token=secret-token',
				'http.url': 'https://user:pass@example.test/api/v1/sync?q=personal-name#frag',
				'quartu.provider': 'github',
				'quartu.operation': 'sync',
				authorization: 'Bearer should-not-leave',
				'http.request.header.cookie': 'quartu_session=should-not-leave',
				'user.email': 'alice@example.test',
				'db.statement': "select * from jobs where id = 'u1'",
				'http.response.status_code': 200
			},
			async (span) => {
				await new Promise((resolve) => setTimeout(resolve, 5));
				await withSpan(
					'quartu.db.load_dashboard',
					{ 'db.system': 'd1', 'db.operation': 'load_dashboard' },
					() => 'ok'
				);
				try {
					await withSpan(FAILING_SPAN, { 'quartu.operation': 'fail' }, () => {
						throw new TypeError('secret error details');
					});
				} catch {
					/* expected */
				}
				span.setAttribute('quartu.outcome', 'ok');
				span.setStatus({ code: SPAN_STATUS.OK, message: 'secret status message' });
				return 'ok';
			},
			{ kind: SPAN_KIND.SERVER }
		);
		assert.equal(result, 'ok');
		await handle.flush();

		const request = requests[0];
		assert.ok(request, 'expected one OTLP export request');
		assert.equal(requests.length, 1);
		assert.equal(request.headers.authorization, 'Bearer test-ingest-key');
		assert.equal(request.headers['content-encoding'], 'gzip');
		assert.match(String(request.headers['content-type']), /^application\/json/);

		const rawBody = gunzipSync(request.body).toString('utf8');
		assert.doesNotMatch(
			rawBody,
			/should-not-leave|alice@example\.test|personal-name|secret-token|user:pass|select \*|secret error details|secret status message/
		);
		assert.doesNotMatch(rawBody, /drop@example\.test/);

		const payload = JSON.parse(rawBody) as {
			resourceSpans: Array<{
				resource: { attributes: Array<{ key: string; value: { stringValue?: string } }> };
				scopeSpans: Array<{
					spans: Array<{
						name: string;
						status: { code: number; message?: string };
						attributes: Array<{ key: string; value: Record<string, unknown> }>;
						events?: unknown[];
						links?: unknown[];
					}>;
				}>;
			}>;
		};
		const resourceSpans = payload.resourceSpans[0];
		assert.ok(resourceSpans);
		const resourceMap = new Map(
			resourceSpans.resource.attributes.map((entry) => [entry.key, entry.value.stringValue])
		);
		assert.equal(resourceMap.get('service.name'), 'quartu-test');
		assert.equal(resourceMap.get('service.version'), '9.9.9');
		assert.equal(resourceMap.get('deployment.environment'), 'test');
		assert.equal(resourceMap.has('user.email'), false);

		const spans = resourceSpans.scopeSpans.flatMap((scope) => scope.spans);
		assert.deepEqual(spans.map((span) => span.name).sort(), [
			GET_SYNC_SPAN,
			'quartu.db.load_dashboard',
			FAILING_SPAN
		]);
		// All spans share one trace id and arrived in a single request.
		const root = spans.find((span) => span.name === GET_SYNC_SPAN);
		assert.ok(root);
		assert.equal(root.status.code, SPAN_STATUS.OK);
		assert.equal('message' in root.status, false);
		const attrs = new Map(root.attributes.map((entry) => [entry.key, entry.value]));
		assert.deepEqual(attrs.get('http.request.method'), { stringValue: 'GET' });
		assert.deepEqual(attrs.get('http.route'), { stringValue: SYNC_PATH });
		assert.deepEqual(attrs.get('http.target'), { stringValue: SYNC_PATH });
		assert.deepEqual(attrs.get('http.url'), { stringValue: 'https://example.test/api/v1/sync' });
		assert.deepEqual(attrs.get('quartu.provider'), { stringValue: 'github' });
		assert.deepEqual(attrs.get('http.response.status_code'), { intValue: 200 });
		for (const forbidden of [
			'authorization',
			'http.request.header.cookie',
			'user.email',
			'db.statement'
		]) {
			assert.equal(attrs.has(forbidden), false, `${forbidden} must not be exported`);
		}
		const failed = spans.find((span) => span.name === FAILING_SPAN);
		assert.ok(failed);
		assert.equal(failed.status.code, 2);
		const failedAttrs = new Map(failed.attributes.map((entry) => [entry.key, entry.value]));
		assert.deepEqual(failedAttrs.get('error.type'), { stringValue: 'TypeError' });
		for (const span of spans) {
			assert.equal('events' in span, false);
			assert.equal('links' in span, false);
		}

		// Noise-only route-list traces are dropped before export.
		const beforeNoise = requests.length;
		await withSpan(
			'GET',
			{ 'http.request.method': 'GET', 'http.target': '/proxy-noise' },
			() => 'noise',
			{ kind: SPAN_KIND.SERVER }
		);
		await handle.flush();
		assert.equal(requests.length, beforeNoise);
	} finally {
		await handle.shutdown();
		await closeServer(server);
	}
});

test('logs bounded OTLP error response detail when export fails', async () => {
	const warnings: string[] = [];
	const server = createServer((_req, res) => {
		res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '30' });
		res.end(
			JSON.stringify({
				error: 'rate limit exceeded',
				detail: 'retry in 30s\n' + 'x'.repeat(500)
			})
		);
	});
	const port = await listen(server);
	const originalWarn = console.warn;
	console.warn = (...args: unknown[]) => {
		warnings.push(args.map(String).join(' '));
	};
	const handle = startTelemetry({
		OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${port}/v1/traces`,
		OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
		OTEL_TRACES_SAMPLER: 'always_on',
		OTEL_BSP_SCHEDULE_DELAY: '60000'
	});
	try {
		await withSpan('GET /error-logging', { 'http.route': '/error-logging' }, () => 'ok');
		await handle.flush();
		const warning = warnings.find((line) => line.includes('export failed'));
		assert.ok(warning, 'expected an export failure warning');
		assert.match(warning, /OTLP exporter returned HTTP 429/);
		assert.match(warning, /rate limit exceeded/);
		assert.equal(warning.includes('\n'), false);
		// Status prefix + bounded snippet (<= 200 chars) fits comfortably.
		assert.ok(warning.length < 400, `warning too long: ${warning.length}`);
	} finally {
		console.warn = originalWarn;
		await handle.shutdown();
		await closeServer(server);
	}
});

test('sampler always_off records no spans and exports nothing', async () => {
	let requests = 0;
	const server = createServer((_req, res) => {
		requests += 1;
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end('{}');
	});
	const port = await listen(server);
	const handle = startTelemetry({
		OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${port}/v1/traces`,
		OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
		OTEL_TRACES_SAMPLER: 'always_off',
		OTEL_BSP_SCHEDULE_DELAY: '60000'
	});
	try {
		assert.equal(handle.enabled, true);
		const value = await withSpan('GET /sampled-out', { 'http.route': '/sampled-out' }, () => 'ok', {
			kind: SPAN_KIND.SERVER
		});
		assert.equal(value, 'ok');
		await handle.flush();
		assert.equal(requests, 0);
	} finally {
		await handle.shutdown();
		await closeServer(server);
	}
});
