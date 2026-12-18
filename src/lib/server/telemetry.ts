import type { RequestEvent } from '@sveltejs/kit';
import { isHttpError, isRedirect } from '@sveltejs/kit';
import * as cloudflareWorkers from 'cloudflare:workers';
import {
	collectTelemetryEnv,
	flushTelemetry,
	isTelemetryActive,
	parseTraceparent,
	SPAN_KIND,
	SPAN_STATUS,
	startTelemetry,
	withSpan,
	type Attributes,
	type TelemetryEnv,
	type TelemetryHandle
} from '#lib/telemetry';
import { cloudflareEnv, type QuartuEnv } from './platform';

const HTTP_STATUS_ATTR = 'http.response.status_code';

/**
 * Server-only telemetry glue: reads OTEL_* variables from the Cloudflare
 * Worker env (plus process.env in local dev/tests), starts the tracing core
 * once per isolate, wraps each incoming request in a root SERVER span and
 * schedules a post-response flush with `waitUntil` so an edge/serverless
 * isolate is not frozen with a buffered trace.
 */

function processTelemetryEnv(): TelemetryEnv {
	const out: TelemetryEnv = {};
	if (typeof process === 'undefined') return out;
	const env: NodeJS.ProcessEnv | undefined = (process as { env?: NodeJS.ProcessEnv }).env;
	if (!env) return out;
	for (const [key, value] of Object.entries(env)) {
		if (key.startsWith('OTEL_') && typeof value === 'string') out[key] = value;
	}
	return out;
}

export function serverTelemetryEnv(env: QuartuEnv = cloudflareEnv()): TelemetryEnv {
	// Cloudflare bindings win over any local process env so production always
	// uses the Worker's configured endpoint/key.
	return {
		...processTelemetryEnv(),
		...collectTelemetryEnv(env)
	};
}

export function ensureServerTelemetry(env?: QuartuEnv): TelemetryHandle {
	// Fast path: once active, startTelemetry returns the existing handle without
	// re-reading the environment.
	if (isTelemetryActive()) return startTelemetry({});
	return startTelemetry(serverTelemetryEnv(env));
}

function waitUntilSafe(promise: Promise<unknown>): void {
	const waitUntil = (cloudflareWorkers as { waitUntil?: (promise: Promise<unknown>) => void })
		.waitUntil;
	if (typeof waitUntil === 'function') {
		try {
			waitUntil(promise);
			return;
		} catch {
			/* fall back to a best-effort flush */
		}
	}
	void promise;
}

/** Flush completed traces after the response without delaying it. */
export function scheduleTelemetryFlush(): void {
	if (!isTelemetryActive()) return;
	waitUntilSafe(flushTelemetry());
}

function routeAttributes(event: RequestEvent, method: string, route: string | null) {
	const pathname = event.url.pathname;
	const attributes: Attributes = {
		'http.request.method': method,
		'http.target': pathname,
		'url.path': pathname,
		'url.scheme': event.url.protocol.replace(/:$/, ''),
		'http.host': event.url.host
	};
	if (route) attributes['http.route'] = route;
	return { pathname, attributes };
}

/**
 * Wrap a SvelteKit request in a root SERVER span named from the stable route
 * id (e.g. `POST /api/v1/sync`), record method/route/status, and flush the
 * trace with `waitUntil` after the response is produced.
 */
export async function traceRequest(
	event: RequestEvent,
	run: () => Promise<Response> | Response
): Promise<Response> {
	const handle = ensureServerTelemetry();
	if (!handle.enabled) return await run();

	const method = event.request.method.toUpperCase();
	const route = event.route.id;
	const { pathname, attributes } = routeAttributes(event, method, route);
	const name = route ? `${method} ${route}` : `${method} ${pathname}`;
	const parent = parseTraceparent(event.request.headers.get('traceparent'));

	try {
		const response = await withSpan(
			name,
			attributes,
			async (span) => {
				try {
					const res = await run();
					span.setAttribute(HTTP_STATUS_ATTR, res.status);
					span.setStatus({
						code: res.status >= 500 ? SPAN_STATUS.ERROR : SPAN_STATUS.OK
					});
					return res;
				} catch (error) {
					if (isRedirect(error)) {
						span.setAttribute(HTTP_STATUS_ATTR, error.status);
						span.setStatus({ code: SPAN_STATUS.OK });
						throw error;
					}
					if (isHttpError(error)) {
						span.setAttribute(HTTP_STATUS_ATTR, error.status);
						span.setStatus({
							code: error.status >= 500 ? SPAN_STATUS.ERROR : SPAN_STATUS.OK
						});
						if (error.status >= 400) span.setAttribute('error.type', 'HttpError');
						throw error;
					}
					throw error;
				}
			},
			{
				kind: SPAN_KIND.SERVER,
				parent,
				ignoreErrors: (error) => isRedirect(error) || isHttpError(error)
			}
		);
		return response;
	} finally {
		scheduleTelemetryFlush();
	}
}
