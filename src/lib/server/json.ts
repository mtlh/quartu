/**
 * JSON `Response` helper mirroring SvelteKit's deprecated `json()` exactly:
 * it sets JSON content-type and content-length (when absent) so API responses
 * keep the same headers without depending on the deprecated helper.
 */
export function jsonResponse(data: unknown, init?: ResponseInit): Response {
	const body = JSON.stringify(data);
	const headers = new Headers(init?.headers);
	if (!headers.has('content-length')) {
		headers.set('content-length', new TextEncoder().encode(body).byteLength.toString());
	}
	if (!headers.has('content-type')) {
		headers.set('content-type', 'application/json');
	}
	return new Response(body, { ...init, headers });
}
