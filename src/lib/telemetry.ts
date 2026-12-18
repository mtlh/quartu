import { AsyncLocalStorage } from 'node:async_hooks';

const HTTP_ROUTE_ATTR = 'http.route';
const HTTP_TARGET_ATTR = 'http.target';
const UNKNOWN_ERROR = 'unknown error';

/**
 * Opt-in OpenTelemetry tracing for the Cloudflare Workers runtime.
 *
 * This is a small, dependency-free OTLP/HTTP JSON implementation rather than
 * the Node OpenTelemetry SDK: Workers do not have Node's request hooks and the
 * Node SDK would add a large bundle for no extra signal. Everything here is a
 * no-op until OTEL_EXPORTER_OTLP_TRACES_ENDPOINT is set (and OTEL_SDK_DISABLED
 * is not "true"). No OpenTelemetry package is imported, and disabled requests
 * only pass through a cheap config check.
 *
 * Privacy: an attribute allowlist plus URL/query stripping, with all span
 * events, links, status messages and unknown attributes dropped. Auth headers,
 * cookies, bodies, SQL statements/parameters, user identifiers, search terms
 * and secrets are never exported, even if a caller adds them to a span.
 */

export type TelemetryEnv = Record<string, string | undefined>;

export type TelemetrySamplerType =
	| 'always_on'
	| 'always_off'
	| 'traceidratio'
	| 'parentbased_always_on'
	| 'parentbased_always_off'
	| 'parentbased_traceidratio';

export interface TelemetryConfig {
	serviceName: string;
	serviceVersion: string | null;
	resourceAttributes: Record<string, string>;
	endpoint: string;
	headers: Record<string, string>;
	compression: 'gzip' | 'none';
	sampler: { type: TelemetrySamplerType; ratio: number };
	batch: {
		maxQueueSize: number;
		maxExportBatchSize: number;
		scheduledDelayMillis: number;
		exportTimeoutMillis: number;
	};
}

export interface TelemetryHandle {
	enabled: boolean;
	flush: () => Promise<void>;
	shutdown: () => Promise<void>;
}

export type Attributes = Record<string, unknown>;
export type SafeAttributeValue = string | number | boolean | string[] | number[] | boolean[];

export const SPAN_KIND = {
	UNSPECIFIED: 0,
	INTERNAL: 1,
	SERVER: 2,
	CLIENT: 3,
	PRODUCER: 4,
	CONSUMER: 5
} as const;

export const SPAN_STATUS = {
	UNSET: 0,
	OK: 1,
	ERROR: 2
} as const;

export interface SpanContext {
	traceId: string;
	spanId: string;
	traceFlags: number;
}

export interface SpanRecord {
	traceId: string;
	spanId: string;
	parentSpanId: string | null;
	name: string;
	kind: number;
	startUnixNano: string;
	endUnixNano: string;
	status: { code: number; message?: string };
	attributes: Attributes;
	events?: unknown[];
	links?: unknown[];
	/** Internal marker used only by the grouper to know the local root ended. */
	isLocalRoot?: boolean;
}

export interface SpanQualityInput {
	name: string;
	attributes: Attributes;
	status: { code: number };
	kind?: number;
}

const DEFAULT_SERVICE_NAME = 'quartu';
const TRACER_NAME = 'quartu';
const MAX_ATTRIBUTE_LENGTH = 512;
const MAX_ATTRIBUTES = 32;
const MAX_SPAN_NAME_LENGTH = 256;
const DEFAULT_MAX_BATCH_BYTES = 900_000;
const DEFAULT_ROOT_SETTLE_DELAY_MS = 25;

// Resource attributes are limited to the small set pulse-trace reads. Anything
// else in OTEL_RESOURCE_ATTRIBUTES is dropped so operators cannot accidentally
// publish PII or host/user-specific values.
const SAFE_RESOURCE_KEYS = new Set([
	'service.name',
	'service.version',
	'deployment.environment',
	'deployment.environment.name'
]);

// Span attributes only keep values useful for hotspots/waterfall that cannot
// carry credentials, request bodies, SQL text or user identifiers.
const SAFE_ATTRIBUTE_KEYS = new Set([
	'http.request.method',
	'http.method',
	HTTP_ROUTE_ATTR,
	'http.response.status_code',
	'http.status_code',
	HTTP_TARGET_ATTR,
	'http.url',
	'http.host',
	'http.scheme',
	'url.full',
	'url.path',
	'url.scheme',
	'url.origin',
	'server.address',
	'server.port',
	'net.peer.name',
	'net.peer.port',
	'net.host.name',
	'net.host.port',
	'next.span_name',
	'next.span_type',
	'next.route',
	'next.rsc',
	'next.page',
	'next.segment',
	'db.system',
	'db.system.name',
	'db.operation',
	'db.operation.name',
	'rpc.system',
	'rpc.service',
	'rpc.method',
	'messaging.system',
	'messaging.operation',
	'error.type',
	'exception.type',
	'quartu.provider',
	'quartu.operation',
	'quartu.component',
	'quartu.outcome',
	'quartu.job_id',
	'quartu.job_name'
]);

const URL_ATTRIBUTE_KEYS = new Set([
	'http.url',
	'url.full',
	'url.path',
	HTTP_TARGET_ATTR,
	'url.origin',
	HTTP_ROUTE_ATTR
]);
const PATH_ONLY_ATTRIBUTE_KEYS = new Set([HTTP_TARGET_ATTR, HTTP_ROUTE_ATTR, 'url.path']);
const URL_IN_TEXT = /https?:\/\/[^\s"'<>]+/gi;

/* ---------- config parsing ---------- */

function trimEnv(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
}

function positiveInt(raw: string | undefined, fallback: number, minimum = 1): number {
	if (!raw) return fallback;
	const value = Number.parseInt(raw.trim(), 10);
	return Number.isFinite(value) && value >= minimum ? value : fallback;
}

function parseKeyValueList(raw: string | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	if (!raw) return out;
	for (const part of raw.split(',')) {
		const entry = part.trim();
		if (!entry) continue;
		const eq = entry.indexOf('=');
		if (eq <= 0) continue;
		const key = entry.slice(0, eq).trim();
		const value = entry.slice(eq + 1).trim();
		if (!key || !value) continue;
		out[key] = value;
	}
	return out;
}

function decodeValue(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

export function parseOtlpHeaders(env: TelemetryEnv): Record<string, string> {
	const merged: Record<string, { key: string; value: string }> = {};
	for (const raw of [env.OTEL_EXPORTER_OTLP_HEADERS, env.OTEL_EXPORTER_OTLP_TRACES_HEADERS]) {
		if (!raw) continue;
		for (const [key, value] of Object.entries(parseKeyValueList(raw))) {
			merged[key.toLowerCase()] = { key, value };
		}
	}
	const headers: Record<string, string> = {};
	for (const { key, value } of Object.values(merged)) headers[key] = value;
	return headers;
}

export function parseResourceAttributes(env: TelemetryEnv): Record<string, string> {
	const parsed = parseKeyValueList(env.OTEL_RESOURCE_ATTRIBUTES);
	const attributes: Record<string, string> = {};
	for (const [key, value] of Object.entries(parsed)) {
		if (SAFE_RESOURCE_KEYS.has(key)) attributes[key] = decodeValue(value);
	}
	const configuredName = trimEnv(env.OTEL_SERVICE_NAME);
	const resourceName = attributes['service.name'];
	const serviceName =
		configuredName && configuredName.length > 0
			? configuredName
			: resourceName && resourceName.length > 0
				? resourceName
				: DEFAULT_SERVICE_NAME;
	attributes['service.name'] = serviceName;
	return attributes;
}

function parseSampler(env: TelemetryEnv): { type: TelemetrySamplerType; ratio: number } {
	const raw = (env.OTEL_TRACES_SAMPLER ?? 'parentbased_always_on').trim().toLowerCase();
	const parsedRatio = Number.parseFloat(env.OTEL_TRACES_SAMPLER_ARG ?? '1');
	const ratio = Number.isFinite(parsedRatio) ? Math.min(1, Math.max(0, parsedRatio)) : 1;
	const supported: TelemetrySamplerType[] = [
		'always_on',
		'always_off',
		'traceidratio',
		'parentbased_always_on',
		'parentbased_always_off',
		'parentbased_traceidratio'
	];
	const type = supported.find((item) => item === raw) ?? 'parentbased_always_on';
	return { type, ratio };
}

export function buildTelemetryConfig(env: TelemetryEnv): TelemetryConfig | null {
	const endpoint = trimEnv(env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT);
	if (!endpoint) return null;
	if (env.OTEL_SDK_DISABLED?.trim().toLowerCase() === 'true') return null;

	const protocol = (
		env.OTEL_EXPORTER_OTLP_TRACES_PROTOCOL ??
		env.OTEL_EXPORTER_OTLP_PROTOCOL ??
		'http/json'
	)
		.trim()
		.toLowerCase();
	if (protocol !== 'http/json') {
		console.warn(
			`[telemetry] unsupported OTLP protocol "${protocol}"; pulse-trace requires http/json. Tracing disabled.`
		);
		return null;
	}

	try {
		const parsedEndpoint = new URL(endpoint);
		if (parsedEndpoint.protocol !== 'https:' && parsedEndpoint.protocol !== 'http:') {
			console.warn('[telemetry] OTLP endpoint must be http(s); tracing disabled.');
			return null;
		}
	} catch {
		console.warn('[telemetry] invalid OTLP endpoint; tracing disabled.');
		return null;
	}

	const resourceAttributes = parseResourceAttributes(env);
	const compressionRaw = (
		env.OTEL_EXPORTER_OTLP_TRACES_COMPRESSION ??
		env.OTEL_EXPORTER_OTLP_COMPRESSION ??
		'none'
	)
		.trim()
		.toLowerCase();
	const maxQueueSize = positiveInt(env.OTEL_BSP_MAX_QUEUE_SIZE, 2048);
	const requestedBatchSize = positiveInt(env.OTEL_BSP_MAX_EXPORT_BATCH_SIZE, 512);
	const maxExportBatchSize = Math.min(requestedBatchSize, maxQueueSize);

	return {
		serviceName: resourceAttributes['service.name'] ?? DEFAULT_SERVICE_NAME,
		serviceVersion: resourceAttributes['service.version'] ?? null,
		resourceAttributes,
		endpoint,
		headers: parseOtlpHeaders(env),
		compression: compressionRaw === 'gzip' ? 'gzip' : 'none',
		sampler: parseSampler(env),
		batch: {
			maxQueueSize,
			maxExportBatchSize,
			scheduledDelayMillis: positiveInt(env.OTEL_BSP_SCHEDULE_DELAY, 5000, 0),
			exportTimeoutMillis: positiveInt(env.OTEL_BSP_EXPORT_TIMEOUT, 30000, 100)
		}
	};
}

/** Extract only string OTEL_* bindings from a Workers env object. */
export function collectTelemetryEnv(
	source: Record<string, unknown> | null | undefined
): TelemetryEnv {
	const out: TelemetryEnv = {};
	if (!source) return out;
	for (const [key, value] of Object.entries(source)) {
		if (key.startsWith('OTEL_') && typeof value === 'string') out[key] = value;
	}
	return out;
}

/* ---------- sanitizer ---------- */

function stripQueryAndFragment(value: string): string {
	let end = value.length;
	const query = value.indexOf('?');
	const hash = value.indexOf('#');
	if (query >= 0 && query < end) end = query;
	if (hash >= 0 && hash < end) end = hash;
	return value.slice(0, end);
}

export function sanitizeUrlValue(value: string): string {
	const trimmed = value.trim();
	try {
		const url = new URL(trimmed);
		if (url.host) {
			// Rebuilding from protocol/host/pathname drops userinfo, query and fragment.
			return `${url.protocol}//${url.host}${url.pathname}`;
		}
	} catch {
		/* not an absolute URL */
	}
	return stripQueryAndFragment(trimmed);
}

function sanitizeText(value: string): string {
	const withSafeUrls = value.replace(URL_IN_TEXT, (match) => sanitizeUrlValue(match));
	return stripQueryAndFragment(withSafeUrls);
}

function truncate(value: string, max: number): string {
	return value.length > max ? value.slice(0, max) : value;
}

function sanitizeAttributeValue(key: string, value: unknown): SafeAttributeValue | undefined {
	if (typeof value === 'string') {
		let text = URL_ATTRIBUTE_KEYS.has(key) ? sanitizeUrlValue(value) : sanitizeText(value);
		if (PATH_ONLY_ATTRIBUTE_KEYS.has(key)) text = stripQueryAndFragment(text);
		return truncate(text, MAX_ATTRIBUTE_LENGTH);
	}
	if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
	if (typeof value === 'boolean') return value;
	if (Array.isArray(value)) {
		const items = value.slice(0, 16);
		if (items.every((item): item is string => typeof item === 'string')) {
			return items.map((item) => truncate(sanitizeText(item), MAX_ATTRIBUTE_LENGTH));
		}
		if (items.every((item): item is number => typeof item === 'number' && Number.isFinite(item))) {
			return items;
		}
		if (items.every((item): item is boolean => typeof item === 'boolean')) return items;
	}
	return undefined;
}

export function sanitizeSpanAttributes(attributes: Attributes | undefined): Attributes {
	const safe: Attributes = {};
	if (!attributes) return safe;
	let count = 0;
	for (const [key, value] of Object.entries(attributes)) {
		if (count >= MAX_ATTRIBUTES) break;
		if (!SAFE_ATTRIBUTE_KEYS.has(key)) continue;
		const sanitized = sanitizeAttributeValue(key, value);
		if (sanitized === undefined) continue;
		safe[key] = sanitized;
		count += 1;
	}
	return safe;
}

export function sanitizeSpanName(name: string): string {
	const safe = truncate(sanitizeText(name), MAX_SPAN_NAME_LENGTH).trim();
	return safe || '(unnamed)';
}

export function sanitizeSpanStatus(status: { code?: number; message?: string } | undefined): {
	code: number;
} {
	const code = status?.code;
	return { code: typeof code === 'number' && Number.isFinite(code) ? code : 0 };
}

export function sanitizeSpanRecord(span: SpanRecord): SpanRecord {
	return {
		traceId: span.traceId,
		spanId: span.spanId,
		parentSpanId: span.parentSpanId,
		name: sanitizeSpanName(span.name),
		kind: span.kind,
		startUnixNano: span.startUnixNano,
		endUnixNano: span.endUnixNano,
		status: sanitizeSpanStatus(span.status),
		attributes: sanitizeSpanAttributes(span.attributes),
		// Events can carry exception messages/stack traces; links can carry
		// arbitrary attributes. Neither is needed for hotspot analysis.
		events: [],
		links: [],
		isLocalRoot: span.isLocalRoot
	};
}

/* ---------- trace-quality filter ---------- */

const SPAN_STATUS_ERROR = 2;

const HTTP_METHOD_NAME = /^(get|post|put|patch|delete|head|options)(\s|$)/;

// Low-value framework lifecycle/cold-start spans. These describe module
// loading, route preparation or framework plumbing rather than route execution
// or upstream latency. Adapted from the olantis filter (Next.js) to the
// SvelteKit / Cloudflare Workers spans this repo can see while still dropping
// Next-style lifecycle spans if an integration ever emits them.
const DROPPED_SPAN_TYPES = new Set([
	// Next-style lifecycle (reference compatibility)
	'Instrumentation.register',
	'Instrumentation.loadModule',
	'LoadComponents.loadRouteModule',
	'RouteModule.prepare',
	'AppRouteRouteModule.loadUserland',
	'NextNodeServer.findPageComponents',
	'NextNodeServer.getLayoutOrPageModule',
	'NextNodeServer.createComponentTree',
	'NextNodeServer.startResponse',
	// SvelteKit / Cloudflare Workers lifecycle
	'SvelteKit.bootstrap',
	'SvelteKit.cold_start',
	'SvelteKit.module.load',
	'SvelteKit.route.resolve',
	'SvelteKit.route.prepare',
	'Cloudflare.bootstrap',
	'Cloudflare.cold_start',
	'Cloudflare.module.load',
	'Worker.bootstrap',
	'Worker.startup',
	'sveltekit.bootstrap',
	'sveltekit.cold_start',
	'sveltekit.module.load',
	'sveltekit.route.resolve',
	'sveltekit.route.prepare',
	'cloudflare.bootstrap',
	'cloudflare.cold_start',
	'cloudflare.module.load',
	'worker.bootstrap',
	'worker.startup'
]);

const MIDDLEWARE_SPAN_TYPES = new Set([
	'Middleware.execute',
	'Middleware',
	'middleware.execute',
	'middleware',
	'Proxy.execute',
	'Proxy',
	'proxy.execute',
	'proxy'
]);

const REQUEST_WRAPPER_SPAN_TYPES = new Set([
	'Next.request',
	'BaseServer.handleRequest',
	'SvelteKit.handle',
	'SvelteKit.request',
	'Cloudflare.fetch',
	'Worker.fetch',
	'sveltekit.handle',
	'sveltekit.request',
	'cloudflare.fetch',
	'worker.fetch'
]);

const DROPPED_SPAN_NAMES = new Set([
	// Next-style lifecycle names (reference compatibility)
	'register instrumentation',
	'load instrumentation module',
	'load route module',
	'prepare route module',
	'load app route module',
	'resolve page components',
	'resolve segment modules',
	'build component tree',
	'start response',
	// SvelteKit / Cloudflare lifecycle names
	'bootstrap',
	'cold start',
	'coldstart',
	'worker startup',
	'worker bootstrap',
	'startup',
	'load module',
	'compile route',
	'prepare handler',
	'resolve route',
	'resolve layout',
	'resolve layout module',
	'load root layout module'
]);

function attributeString(attributes: Attributes, key: string): string | undefined {
	const value = attributes[key];
	return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function attributeStatus(attributes: Attributes): number | undefined {
	for (const key of ['http.response.status_code', 'http.status_code']) {
		const value = attributes[key];
		if (typeof value === 'number' && Number.isFinite(value)) return value;
		if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
			const parsed = Number(value.trim());
			if (Number.isFinite(parsed)) return parsed;
		}
	}
	return undefined;
}

function spanType(attributes: Attributes): string | undefined {
	for (const key of [
		'next.span_type',
		'sveltekit.span_type',
		'cloudflare.span_type',
		'quartu.span_type'
	]) {
		const value = attributeString(attributes, key);
		if (value) return value;
	}
	return undefined;
}

function hasRoute(attributes: Attributes): boolean {
	return (
		attributeString(attributes, HTTP_ROUTE_ATTR) !== undefined ||
		attributeString(attributes, 'next.route') !== undefined ||
		attributeString(attributes, 'sveltekit.route') !== undefined ||
		attributeString(attributes, 'cloudflare.route') !== undefined
	);
}

function isFailureSpan(span: SpanQualityInput): boolean {
	if (span.status.code === SPAN_STATUS_ERROR) return true;
	if (span.attributes['error.type'] !== undefined) return true;
	const status = attributeStatus(span.attributes);
	return status !== undefined && status >= 400;
}

/**
 * True for bootstrap/cold-start/framework lifecycle, middleware, proxy and
 * route-less request-wrapper spans that are safe to omit. Route/render/
 * execution/handler/fetch/custom spans stay, and failures are never dropped so
 * real errors remain visible in trace error rates.
 */
export function isLowValueSpan(span: SpanQualityInput): boolean {
	if (isFailureSpan(span)) return false;
	const attributes = span.attributes;
	const type = spanType(attributes);
	if (type) {
		if (DROPPED_SPAN_TYPES.has(type)) return true;
		if (MIDDLEWARE_SPAN_TYPES.has(type)) return true;
		if (REQUEST_WRAPPER_SPAN_TYPES.has(type)) return !hasRoute(attributes);
		return false;
	}
	const normalizedName = span.name.trim().toLowerCase();
	if (DROPPED_SPAN_NAMES.has(normalizedName)) return true;
	if (normalizedName === 'middleware' || normalizedName.startsWith('middleware ')) return true;
	if (
		normalizedName === 'proxy' ||
		normalizedName.startsWith('proxy ') ||
		normalizedName.startsWith('proxy:')
	) {
		return true;
	}
	// Route-less outer request wrappers ("GET", "GET /no-route", etc). A
	// route-bearing request span keeps its stable route metadata and survives.
	if (!hasRoute(attributes) && HTTP_METHOD_NAME.test(normalizedName)) return true;
	return false;
}

/**
 * Filter one complete trace's spans. A trace whose spans are all low-value
 * noise becomes empty and is not exported; useful spans keep their original
 * order and parent ids (pulse-trace promotes orphans to roots).
 */
export function filterTraceSpans<T extends SpanQualityInput>(spans: T[]): T[] {
	return spans.filter((span) => !isLowValueSpan(span));
}

/* ---------- context, sampling and span lifecycle ---------- */

function randomHex(bytes: number): string {
	const values = new Uint8Array(bytes);
	for (;;) {
		crypto.getRandomValues(values);
		let out = '';
		for (const byte of values) out += byte.toString(16).padStart(2, '0');
		// pulse-trace rejects all-zero trace/span ids.
		if (!/^0+$/.test(out)) return out;
	}
}

export function parseTraceparent(header: string | null | undefined): SpanContext | null {
	if (!header) return null;
	const match = /^([0-9a-fA-F]{2})-([0-9a-fA-F]{32})-([0-9a-fA-F]{16})-([0-9a-fA-F]{2})$/.exec(
		header.trim()
	);
	if (!match) return null;
	if (Number.parseInt(match[1], 16) === 0xff) return null;
	const traceId = match[2].toLowerCase();
	const spanId = match[3].toLowerCase();
	const traceFlags = Number.parseInt(match[4], 16) & 1;
	if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) return null;
	return { traceId, spanId, traceFlags };
}

function ratioIsSampled(traceId: string, ratio: number): boolean {
	if (ratio >= 1) return true;
	if (ratio <= 0) return false;
	// 13 hex digits = 52 bits, exactly representable as a JS number.
	const value = Number.parseInt(traceId.slice(-13), 16);
	return value / 0x10000000000000 < ratio;
}

function sampleTrace(
	config: TelemetryConfig,
	traceId: string,
	parent: SpanContext | null
): boolean {
	const { type, ratio } = config.sampler;
	if (parent && type.startsWith('parentbased_')) {
		return (parent.traceFlags & 1) === 1;
	}
	switch (type) {
		case 'always_off':
		case 'parentbased_always_off':
			return false;
		case 'traceidratio':
		case 'parentbased_traceidratio':
			return ratioIsSampled(traceId, ratio);
		case 'always_on':
		case 'parentbased_always_on':
		default:
			return true;
	}
}

export interface SpanHandle {
	setAttribute: (key: string, value: unknown) => void;
	setStatus: (status: { code: number; message?: string }) => void;
	recordError: (error: unknown) => void;
	end: () => void;
	isRecording: () => boolean;
}

const NOOP_SPAN: SpanHandle = {
	setAttribute: () => undefined,
	setStatus: () => undefined,
	recordError: () => undefined,
	end: () => undefined,
	isRecording: () => false
};

const TELEMETRY_STATE_KEY = Symbol.for('quartu.telemetry.state.v1');

interface TelemetryState {
	enabled: boolean;
	config: TelemetryConfig | null;
	processor: TraceGroupProcessor | null;
	handle: TelemetryHandle | null;
	als: AsyncLocalStorage<SpanContext>;
	serviceName: string;
}

function isTelemetryState(value: unknown): value is TelemetryState {
	return (
		typeof value === 'object' &&
		value !== null &&
		'enabled' in value &&
		'config' in value &&
		'processor' in value &&
		'handle' in value &&
		'als' in value &&
		'serviceName' in value
	);
}

function getTelemetryState(): TelemetryState {
	const existing: unknown = Reflect.get(globalThis, TELEMETRY_STATE_KEY);
	if (isTelemetryState(existing)) return existing;
	const state: TelemetryState = {
		enabled: false,
		config: null,
		processor: null,
		handle: null,
		als: new AsyncLocalStorage<SpanContext>(),
		serviceName: DEFAULT_SERVICE_NAME
	};
	Reflect.set(globalThis, TELEMETRY_STATE_KEY, state);
	return state;
}

interface InternalSpan {
	record: SpanRecord;
	wallStartMs: number;
	perfStartMs: number;
	ended: boolean;
	statusSet: boolean;
	handle: SpanHandle;
}

function perfNow(): number {
	return typeof performance !== 'undefined' && typeof performance.now === 'function'
		? performance.now()
		: Date.now();
}

function finishSpan(state: TelemetryState, span: InternalSpan): void {
	if (span.ended) return;
	span.ended = true;
	const durationMs = Math.max(0, perfNow() - span.perfStartMs);
	const startNs = BigInt(span.wallStartMs) * 1_000_000n;
	const endNs = startNs + BigInt(Math.max(0, Math.round(durationMs * 1_000_000)));
	span.record.startUnixNano = startNs.toString();
	span.record.endUnixNano = endNs.toString();
	state.processor?.onEnd(span.record);
}

function startSpanInternal(
	state: TelemetryState,
	config: TelemetryConfig,
	name: string,
	attributes: Attributes,
	options: WithSpanOptions
): { span: InternalSpan; context: SpanContext } | null {
	const active = options.root ? undefined : state.als.getStore();
	let parent: SpanContext | null = null;
	if (active) parent = active;
	else if (!options.root && options.parent) parent = options.parent;
	const isLocalRoot = active === undefined;
	const traceId = parent?.traceId ?? randomHex(16);
	if (!sampleTrace(config, traceId, parent)) return null;
	const spanId = randomHex(8);
	const traceFlags = 1;
	const wallStartMs = Date.now();
	const perfStartMs = perfNow();
	const record: SpanRecord = {
		traceId,
		spanId,
		parentSpanId: parent?.spanId ?? null,
		name,
		kind: options.kind ?? SPAN_KIND.INTERNAL,
		startUnixNano: (BigInt(wallStartMs) * 1_000_000n).toString(),
		endUnixNano: (BigInt(wallStartMs) * 1_000_000n).toString(),
		status: { code: SPAN_STATUS.UNSET },
		attributes: { ...attributes },
		isLocalRoot
	};
	const internal: InternalSpan = {
		record,
		wallStartMs,
		perfStartMs,
		ended: false,
		statusSet: false,
		handle: {
			setAttribute: (key, value) => {
				if (!internal.ended) record.attributes[key] = value;
			},
			setStatus: (status) => {
				if (internal.ended) return;
				internal.statusSet = true;
				// Status messages are deliberately dropped (they can carry SQL,
				// URLs or upstream error bodies).
				record.status = { code: status.code };
			},
			recordError: (error) => {
				if (internal.ended) return;
				internal.statusSet = true;
				record.status = { code: SPAN_STATUS.ERROR };
				record.attributes['error.type'] = error instanceof Error ? error.name : 'Error';
			},
			end: () => {
				finishSpan(state, internal);
			},
			isRecording: () => !internal.ended
		}
	};
	const context: SpanContext = { traceId, spanId, traceFlags };
	return { span: internal, context };
}

export interface WithSpanOptions {
	kind?: number;
	/** Inbound W3C trace context (e.g. parsed traceparent) when no local parent is active. */
	parent?: SpanContext | null;
	/** Force a new trace root even when a span context is active. */
	root?: boolean;
	/** Return true for control-flow throws (e.g. SvelteKit redirects) that are not errors. */
	ignoreErrors?: (error: unknown) => boolean;
}

export function isTelemetryActive(): boolean {
	const state = getTelemetryState();
	return state.enabled && state.processor !== null && state.config !== null;
}

export function isTelemetryConfigured(env: TelemetryEnv = defaultTelemetryEnv()): boolean {
	return buildTelemetryConfig(env) !== null;
}

export function getTelemetryServiceName(): string {
	return getTelemetryState().serviceName;
}

/**
 * Run `fn` inside a span when tracing is active and sampled. When tracing is
 * disabled (the default) this returns `fn`'s result directly without creating
 * a span, allocating context, or wrapping the result in a promise.
 */
export function withSpan<T>(
	name: string,
	attributes: Attributes,
	fn: (span: SpanHandle) => T | Promise<T>,
	options: WithSpanOptions = {}
): T | Promise<T> {
	const state = getTelemetryState();
	if (!state.enabled || !state.config || !state.processor) return fn(NOOP_SPAN);
	const created = startSpanInternal(state, state.config, name, attributes, options);
	if (!created) return fn(NOOP_SPAN);
	const { span, context } = created;
	return state.als.run(context, async () => {
		try {
			const result = await fn(span.handle);
			if (!span.statusSet) {
				span.statusSet = true;
				span.record.status = { code: SPAN_STATUS.OK };
			}
			return result;
		} catch (error) {
			if (!options.ignoreErrors?.(error)) span.handle.recordError(error);
			throw error;
		} finally {
			finishSpan(state, span);
		}
	});
}

/* ---------- trace-aware grouping and OTLP export ---------- */

interface TraceGroup {
	spans: SpanRecord[];
	rootEnded: boolean;
	timer: ReturnType<typeof setTimeout> | null;
}

export interface TraceProcessorOptions {
	maxExportBatchSize: number;
	scheduledDelayMillis: number;
	maxBatchBytes?: number;
	exportBatch: (spans: SpanRecord[]) => Promise<void>;
	onError?: (error: unknown) => void;
}

/**
 * Trace-aware span grouper/exporter.
 *
 * pulse-trace upserts one row per trace id (a later export of the same trace
 * replaces the earlier one), so a trace must always be exported in a single
 * request. This grouper waits for the local root span, filters low-value
 * noise, remembers recently exported traces so late spans re-export the full
 * trace, and batches whole traces together without ever splitting a trace
 * across requests.
 */
export class TraceGroupProcessor {
	private readonly exportBatch: (spans: SpanRecord[]) => Promise<void>;
	private readonly onError: (error: unknown) => void;
	private readonly maxExportBatchSize: number;
	private readonly maxBatchBytes: number;
	private readonly rootSettleMillis: number;
	private readonly recentSpans = new Map<string, SpanRecord[]>();
	private readonly groups = new Map<string, TraceGroup>();
	private pendingTraces: SpanRecord[][] = [];
	private pendingSpanCount = 0;
	private pendingBytes = 0;
	private readonly exportQueue: SpanRecord[][] = [];
	private draining: Promise<void> | null = null;
	private shutdownPromise: Promise<void> | null = null;
	private stopped = false;

	constructor(options: TraceProcessorOptions) {
		this.exportBatch = options.exportBatch;
		this.onError = options.onError ?? (() => undefined);
		this.maxExportBatchSize = Math.max(1, options.maxExportBatchSize);
		this.maxBatchBytes = Math.max(1, options.maxBatchBytes ?? DEFAULT_MAX_BATCH_BYTES);
		const delay = Math.max(0, options.scheduledDelayMillis);
		// Keep the settle delay short once the root ended; the configured batch
		// delay is used as the fallback ceiling for very small values.
		this.rootSettleMillis = Math.min(delay, DEFAULT_ROOT_SETTLE_DELAY_MS);
	}

	onEnd(span: SpanRecord): void {
		if (this.stopped) return;
		const traceId = span.traceId;
		let group = this.groups.get(traceId);
		if (!group) {
			const previous = this.recentSpans.get(traceId);
			group = {
				spans: previous ? [...previous] : [],
				rootEnded: previous !== undefined,
				timer: null
			};
			this.groups.set(traceId, group);
			if (previous) this.armTimer(traceId, group);
		}
		group.spans.push(span);
		const isRoot =
			span.isLocalRoot === true ||
			!span.parentSpanId ||
			/^0+$/.test(span.parentSpanId) ||
			span.parentSpanId === span.spanId;
		if (isRoot && !group.rootEnded) {
			group.rootEnded = true;
			this.armTimer(traceId, group);
		}
	}

	async flushReady(): Promise<void> {
		for (const [traceId, group] of [...this.groups]) {
			if (group.rootEnded) this.completeTrace(traceId, group);
		}
		this.flushPendingBatch();
		await this.awaitDrain();
	}

	shutdown(): Promise<void> {
		if (this.shutdownPromise) return this.shutdownPromise;
		this.shutdownPromise = (async () => {
			this.stopped = true;
			for (const [traceId, group] of [...this.groups]) {
				this.completeTrace(traceId, group);
			}
			this.flushPendingBatch();
			await this.awaitDrain();
		})();
		return this.shutdownPromise;
	}

	private armTimer(traceId: string, group: TraceGroup): void {
		if (group.timer) clearTimeout(group.timer);
		const timer = setTimeout(() => {
			group.timer = null;
			this.completeTrace(traceId, group);
			this.flushPendingBatch();
		}, this.rootSettleMillis);
		// Node timers are unref'ed so a lingering fallback timer never keeps a
		// process/test alive; Workers timers are plain numbers.
		(timer as { unref?: () => void }).unref?.();
		group.timer = timer;
	}

	private clearTimer(group: TraceGroup): void {
		if (!group.timer) return;
		clearTimeout(group.timer);
		group.timer = null;
	}

	private completeTrace(traceId: string, group: TraceGroup): void {
		this.clearTimer(group);
		if (this.groups.get(traceId) === group) this.groups.delete(traceId);
		if (!group.spans.length) return;
		const exportable = filterTraceSpans(group.spans);
		if (!exportable.length) return;
		const sanitized = exportable.map(sanitizeSpanRecord);
		this.remember(traceId, sanitized);
		this.enqueueTrace(sanitized);
	}

	private remember(traceId: string, spans: SpanRecord[]): void {
		this.recentSpans.delete(traceId);
		this.recentSpans.set(traceId, [...spans]);
		while (this.recentSpans.size > 200) {
			const oldest = this.recentSpans.keys().next().value;
			if (oldest === undefined) break;
			this.recentSpans.delete(oldest);
		}
	}

	private enqueueTrace(spans: SpanRecord[]): void {
		const bytes = JSON.stringify(spans).length;
		if (
			this.pendingTraces.length > 0 &&
			(this.pendingSpanCount + spans.length > this.maxExportBatchSize ||
				this.pendingBytes + bytes > this.maxBatchBytes)
		) {
			this.flushPendingBatch();
		}
		this.pendingTraces.push(spans);
		this.pendingSpanCount += spans.length;
		this.pendingBytes += bytes;
		if (
			this.pendingSpanCount >= this.maxExportBatchSize ||
			this.pendingBytes >= this.maxBatchBytes
		) {
			this.flushPendingBatch();
		}
	}

	private flushPendingBatch(): void {
		if (!this.pendingTraces.length) return;
		const combined = this.pendingTraces.flat();
		this.pendingTraces = [];
		this.pendingSpanCount = 0;
		this.pendingBytes = 0;
		this.exportQueue.push(combined);
		this.ensureDraining();
	}

	private ensureDraining(): void {
		if (this.draining) return;
		const run = (async () => {
			while (this.exportQueue.length > 0) {
				const batch = this.exportQueue.shift();
				if (!batch) continue;
				try {
					await this.exportBatch(batch);
				} catch (error) {
					this.onError(error);
				}
			}
		})();
		this.draining = run;
		void run.finally(() => {
			if (this.draining === run) this.draining = null;
			if (this.exportQueue.length > 0) this.ensureDraining();
		});
	}

	private async awaitDrain(): Promise<void> {
		while (this.exportQueue.length > 0 || this.draining !== null) {
			const current = this.draining;
			if (current) await current;
			else await Promise.resolve();
		}
	}
}

function encodeAnyValue(value: SafeAttributeValue): Record<string, unknown> {
	if (typeof value === 'string') return { stringValue: value };
	if (typeof value === 'boolean') return { boolValue: value };
	if (typeof value === 'number') {
		return Number.isInteger(value) ? { intValue: value } : { doubleValue: value };
	}
	if (Array.isArray(value)) {
		return { arrayValue: { values: value.map((item) => encodeAnyValue(item)) } };
	}
	return { stringValue: String(value) };
}

export function encodeOtlpAttributes(attributes: Record<string, SafeAttributeValue>): Array<{
	key: string;
	value: Record<string, unknown>;
}> {
	return Object.entries(attributes).map(([key, value]) => ({
		key,
		value: encodeAnyValue(value)
	}));
}

function encodeOtlpSpan(span: SpanRecord): Record<string, unknown> {
	const safeAttributes = sanitizeSpanAttributes(span.attributes);
	const encodedAttributes = encodeOtlpAttributes(
		Object.fromEntries(
			Object.entries(safeAttributes).filter(
				(entry): entry is [string, SafeAttributeValue] => entry[1] !== undefined
			)
		)
	);
	const out: Record<string, unknown> = {
		traceId: span.traceId,
		spanId: span.spanId,
		name: sanitizeSpanName(span.name),
		kind: span.kind,
		startTimeUnixNano: span.startUnixNano,
		endTimeUnixNano: span.endUnixNano,
		attributes: encodedAttributes,
		status: sanitizeSpanStatus(span.status)
	};
	if (span.parentSpanId) out.parentSpanId = span.parentSpanId;
	return out;
}

export function buildOtlpPayload(config: TelemetryConfig, spans: SpanRecord[]): string {
	const resource = encodeOtlpAttributes(config.resourceAttributes);
	const scope: Record<string, unknown> = { name: TRACER_NAME };
	if (config.serviceVersion) scope.version = config.serviceVersion;
	return JSON.stringify({
		resourceSpans: [
			{
				resource: { attributes: resource },
				scopeSpans: [
					{
						scope,
						spans: spans.map(encodeOtlpSpan)
					}
				]
			}
		]
	});
}

async function gzipBytes(input: Uint8Array): Promise<ArrayBuffer> {
	const stream = new Response(input as BodyInit).body;
	if (!stream) throw new Error('response body stream unavailable');
	const compressed = stream.pipeThrough(new CompressionStream('gzip'));
	return new Response(compressed).arrayBuffer();
}

async function readResponseSnippet(res: Response, limit = 200): Promise<string> {
	if (!res.body) return '';
	const reader = res.body.getReader();
	const decoder = new TextDecoder();
	let out = '';
	try {
		while (out.length < limit) {
			const { done, value } = await reader.read();
			if (done) break;
			out += decoder.decode(value, { stream: true });
		}
	} catch {
		// best-effort diagnostic only
	} finally {
		await reader.cancel().catch(() => undefined);
	}
	return out.replace(/\s+/g, ' ').trim().slice(0, limit);
}

async function sendOtlpBatch(config: TelemetryConfig, spans: SpanRecord[]): Promise<void> {
	const bytes = new TextEncoder().encode(buildOtlpPayload(config, spans));
	const headers: Record<string, string> = { ...config.headers, 'content-type': 'application/json' };
	let body: BodyInit = bytes;
	if (config.compression === 'gzip' && typeof CompressionStream !== 'undefined') {
		body = await gzipBytes(bytes);
		headers['content-encoding'] = 'gzip';
	}
	const signal =
		typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
			? AbortSignal.timeout(config.batch.exportTimeoutMillis)
			: undefined;
	const res = await fetch(config.endpoint, {
		method: 'POST',
		headers,
		body,
		signal
	});
	if (!res.ok) {
		// Include a bounded snippet of the collector's error body (e.g. gzip /
		// protocol / rate-limit reasons) instead of an opaque status code.
		const detail = await readResponseSnippet(res).catch(() => '');
		throw new Error(`OTLP exporter returned HTTP ${res.status}${detail ? `: ${detail}` : ''}`);
	}
	await res.body?.cancel().catch(() => undefined);
}

const DISABLED_HANDLE: TelemetryHandle = {
	enabled: false,
	flush: () => Promise.resolve(),
	shutdown: () => Promise.resolve()
};

function defaultTelemetryEnv(): TelemetryEnv {
	if (typeof process === 'undefined') return {};
	const env: NodeJS.ProcessEnv | undefined = (process as { env?: NodeJS.ProcessEnv }).env;
	return env ?? {};
}

export function startTelemetry(env: TelemetryEnv = defaultTelemetryEnv()): TelemetryHandle {
	const state = getTelemetryState();
	if (state.enabled && state.processor && state.handle) return state.handle;
	const config = buildTelemetryConfig(env);
	if (!config) return DISABLED_HANDLE;

	const processor = new TraceGroupProcessor({
		maxExportBatchSize: config.batch.maxExportBatchSize,
		scheduledDelayMillis: config.batch.scheduledDelayMillis,
		exportBatch: (spans) => sendOtlpBatch(config, spans),
		onError: (error) => {
			console.warn(
				'[telemetry] export failed:',
				error instanceof Error ? error.message.slice(0, 500) : UNKNOWN_ERROR
			);
		}
	});

	let stopped = false;
	const flush = async () => {
		if (stopped) return;
		await processor.flushReady();
	};
	const shutdown = async () => {
		if (stopped) return;
		stopped = true;
		try {
			await processor.shutdown();
		} finally {
			if (state.processor === processor) {
				state.enabled = false;
				state.config = null;
				state.processor = null;
				state.handle = null;
				state.serviceName = DEFAULT_SERVICE_NAME;
			}
		}
	};
	const handle: TelemetryHandle = { enabled: true, flush, shutdown };

	state.enabled = true;
	state.config = config;
	state.processor = processor;
	state.handle = handle;
	state.serviceName = config.serviceName;
	return handle;
}

export async function flushTelemetry(): Promise<void> {
	const processor = getTelemetryState().processor;
	if (!processor) return;
	try {
		await processor.flushReady();
	} catch (error) {
		console.warn(
			'[telemetry] flush failed:',
			error instanceof Error ? error.message.slice(0, 200) : UNKNOWN_ERROR
		);
	}
}

export async function shutdownTelemetry(): Promise<void> {
	const handle = getTelemetryState().handle;
	if (!handle) return;
	try {
		await handle.shutdown();
	} catch (error) {
		console.warn(
			'[telemetry] shutdown failed:',
			error instanceof Error ? error.message.slice(0, 200) : UNKNOWN_ERROR
		);
	}
}
