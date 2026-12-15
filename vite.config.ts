import adapter from '@sveltejs/adapter-cloudflare';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
	plugins: [
		sveltekit({
			compilerOptions: {
				// Force runes mode for the project, except for libraries. Can be removed in svelte 6.
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true
			},
			adapter: adapter(),
			// Inline all page CSS so the first paint isn't blocked by stylesheet requests.
			inlineStyleThreshold: Infinity,
			// CSP is only enforced in production builds: Vite's dev server injects
			// inline scripts and styles that a nonce-based policy would block.
			csp:
				command === 'build'
					? {
							mode: 'auto',
							directives: {
								'default-src': ['self'],
								'script-src': ['self'],
								// 'unsafe-hashes' + the announcer's exact style hash: SvelteKit's
								// client runtime creates its aria-live announcer with an inline
								// style attribute, which a bare 'self' blocks (console violation).
								'style-src': [
									'self',
									'unsafe-hashes',
									'sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo='
								],
								'img-src': ['self', 'data:'],
								'font-src': ['self'],
								'connect-src': ['self'],
								'object-src': ['none'],
								'base-uri': ['self'],
								'form-action': ['self'],
								'frame-ancestors': ['none']
							}
						}
					: undefined
		})
	]
}));
