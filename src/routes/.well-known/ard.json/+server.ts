import type { RequestHandler } from './$types';

/**
 * ARD (Agentic Resource Discovery) manifest, served at
 * `/.well-known/ard.json` so agents/registries can discover Quartu's
 * llms.txt. Public path (see hooks.server.ts isPublic); the entry
 * catalogs the llms.txt resource — Quartu exposes no MCP server or
 * agent skill of its own.
 */
const manifest = {
	specVersion: '0.91',
	entries: [
		{
			identifier: 'urn:air:quartu:quartu:llms-txt',
			displayName: 'Quartu llms.txt',
			type: 'application/markdown',
			url: 'https://quartu.matthewtlharvey.workers.dev/llms.txt',
			representativeQueries: [
				'What is Quartu?',
				'How do I sync local cron jobs to Quartu?',
				'How do I create an HTTP cron job with the Quartu CLI?'
			]
		}
	]
};

export const GET: RequestHandler = () =>
	new Response(JSON.stringify(manifest, null, 2), {
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'public, max-age=3600'
		}
	});
