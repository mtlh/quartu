import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import svelte from 'eslint-plugin-svelte';
import sonarjs from 'eslint-plugin-sonarjs';
import { defineConfig, includeIgnoreFile } from 'eslint/config';
import globals from 'globals';
import path from 'node:path';
import ts from 'typescript-eslint';

const rootDir = import.meta.dirname;
const gitignorePath = path.resolve(rootDir, '.gitignore');

export default defineConfig(
	includeIgnoreFile(gitignorePath),
	{
		ignores: [
			'worker-configuration.d.ts',
			'cli/dist/**',
			'cli/node_modules/**',
			'.pulse/**',
			'.lh-reports/**'
		]
	},
	js.configs.recommended,
	svelte.configs.recommended,
	{
		files: ['**/*.{ts,svelte}'],
		extends: [ts.configs.strictTypeChecked],
		languageOptions: {
			parserOptions: {
				project: ['./tsconfig.json', './cli/tsconfig.eslint.json'],
				tsconfigRootDir: rootDir,
				extraFileExtensions: ['.svelte']
			}
		},
		rules: {
			'@typescript-eslint/no-explicit-any': 'error',
			'@typescript-eslint/consistent-type-imports': 'error',
			'@typescript-eslint/no-unused-vars': [
				'error',
				{
					argsIgnorePattern: '^_',
					varsIgnorePattern: '^_',
					caughtErrorsIgnorePattern: '^_',
					ignoreRestSiblings: true
				}
			],
			'@typescript-eslint/restrict-template-expressions': [
				'error',
				{ allowBoolean: true, allowNumber: true }
			]
		}
	},
	{
		files: ['**/*.test.ts', 'cli/test/**/*.ts'],
		rules: {
			// node:test registers async describe/it callbacks and vitest mocks are async
			// by contract even when they don't await anything.
			'@typescript-eslint/no-floating-promises': 'off',
			'@typescript-eslint/require-await': 'off'
		}
	},
	prettier,
	svelte.configs.prettier,
	{
		plugins: { sonarjs },
		languageOptions: { globals: { ...globals.browser, ...globals.node } },
		rules: {
			// typescript-eslint strongly recommend that you do not use the no-undef lint rule on TypeScript projects.
			// see: https://typescript-eslint.io/troubleshooting/faqs/eslint/#i-get-errors-from-the-no-undef-rule-about-global-variables-not-being-defined-even-though-there-are-no-typescript-errors
			'no-undef': 'off',
			'sonarjs/no-duplicate-string': 'error',
			'sonarjs/no-identical-functions': 'error',
			'sonarjs/no-duplicated-branches': 'error',
			'sonarjs/no-identical-expressions': 'error',
			'sonarjs/no-all-duplicated-branches': 'error'
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts', '**/*.svelte.js'],
		languageOptions: {
			parserOptions: {
				parser: ts.parser
			}
		}
	}
);
