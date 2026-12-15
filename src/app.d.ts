// See https://svelte.dev/docs/kit/types#app.d.ts
// D1Database is provided globally by worker-configuration.d.ts (wrangler types).

declare global {
	namespace App {
		interface Locals {
			ownerAuthed: boolean;
		}
		// No App.Platform in SvelteKit 3: bindings come from `cloudflare:workers`
		// via src/lib/server/platform.ts (cloudflareEnv()).
	}
}

export {};
