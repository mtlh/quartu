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
								'style-src': ['self'],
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
