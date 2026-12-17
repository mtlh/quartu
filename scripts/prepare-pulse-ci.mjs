#!/usr/bin/env node
/**
 * Builds the CI-only Pulse config from `.pulse.json` and migrates an older
 * downloaded baseline to the same local origin.
 *
 * `.pulse.json` keeps canonical production URLs for manual/ad-hoc audits.
 * CI compares local production builds only, so both the main baseline job and
 * the PR gate run this script: it copies the config to `.pulse/ci.json` with
 * every page/API/UI target rewritten to PULSE_BASE_URL (the full local stack
 * on 127.0.0.1:4173), then rewrites `.pulse/baseline.json` keys and entry URLs
 * from the production origins to that origin. The baseline migration keeps a
 * baseline captured before this change comparable under `--require-baseline`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const configPath = path.join(repoRoot, '.pulse.json');
const ciDir = path.join(repoRoot, '.pulse');
const ciConfigPath = path.join(ciDir, 'ci.json');
const baselinePath = path.join(ciDir, 'baseline.json');
const baseUrl = new URL(process.env.PULSE_BASE_URL ?? 'http://127.0.0.1:4173');

if (baseUrl.pathname !== '/' || baseUrl.search || baseUrl.hash) {
	throw new Error(`PULSE_BASE_URL must be a bare origin (got ${baseUrl.href})`);
}
const baseOrigin = baseUrl.origin;

const config = JSON.parse(readFileSync(configPath, 'utf8'));

function pageUrl(entry) {
	const raw = typeof entry === 'string' ? entry : entry?.url;
	return typeof raw === 'string' ? raw : undefined;
}

function isHttpUrl(value) {
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:';
	} catch {
		return false;
	}
}

const canonicalOrigins = new Set(
	(config.urls ?? [])
		.map(pageUrl)
		.filter(isHttpUrl)
		.map((url) => new URL(url).origin)
);
if (canonicalOrigins.size === 0) {
	throw new Error('Expected at least one http(s) page URL in .pulse.json');
}

function rewriteTarget(value) {
	const url = new URL(value);
	url.protocol = baseUrl.protocol;
	url.host = baseUrl.host;
	return url.toString();
}

function rewriteEntry(entry) {
	if (typeof entry === 'string') return rewriteTarget(entry);
	if (!entry || typeof entry !== 'object') return entry;
	const next = { ...entry };
	if (typeof next.url === 'string') next.url = rewriteTarget(next.url);
	if (Array.isArray(next.steps)) {
		next.steps = next.steps.map((step) => {
			if (
				step &&
				typeof step === 'object' &&
				step.action === 'navigate' &&
				typeof step.url === 'string'
			) {
				return { ...step, url: rewriteTarget(step.url) };
			}
			return step;
		});
	}
	if (next.expect && typeof next.expect === 'object' && typeof next.expect.finalUrl === 'string') {
		next.expect = { ...next.expect, finalUrl: rewriteTarget(next.expect.finalUrl) };
	}
	return next;
}

const ciConfig = {
	...config,
	urls: (config.urls ?? []).map(rewriteEntry),
	...(Array.isArray(config.api) ? { api: config.api.map(rewriteEntry) } : {}),
	...(Array.isArray(config.actions) ? { actions: config.actions.map(rewriteEntry) } : {})
};

function assertLocalTargets(targets, section) {
	for (const entry of targets) {
		if (typeof entry === 'string') {
			if (new URL(entry).origin !== baseOrigin) {
				throw new Error(`${section} URL is not local: ${entry}`);
			}
			continue;
		}
		if (entry && typeof entry.url === 'string' && new URL(entry.url).origin !== baseOrigin) {
			throw new Error(`${section} URL is not local: ${entry.url}`);
		}
	}
}
assertLocalTargets(ciConfig.urls, 'urls');
if (Array.isArray(ciConfig.api)) assertLocalTargets(ciConfig.api, 'api');
if (Array.isArray(ciConfig.actions)) {
	assertLocalTargets(
		ciConfig.actions.filter((action) => action?.kind === 'ui' && action.url),
		'ui action'
	);
}

mkdirSync(ciDir, { recursive: true });
writeFileSync(ciConfigPath, `${JSON.stringify(ciConfig, null, '\t')}\n`);

function localizeCanonical(value) {
	let out = value;
	for (const origin of canonicalOrigins) out = out.split(origin).join(baseOrigin);
	return out;
}

function localizeEntry(entry) {
	if (!entry || typeof entry !== 'object') return entry;
	const next = { ...entry };
	if (typeof next.url === 'string') next.url = localizeCanonical(next.url);
	if (typeof next.finalUrl === 'string') next.finalUrl = localizeCanonical(next.finalUrl);
	return next;
}

function migrateSection(section) {
	if (!section || typeof section !== 'object') return section;
	const next = {};
	for (const [key, value] of Object.entries(section)) {
		next[localizeCanonical(key)] = localizeEntry(value);
	}
	return next;
}

let migratedBaseline = false;
if (existsSync(baselinePath)) {
	const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
	if (baseline && typeof baseline === 'object') {
		if (baseline.results) baseline.results = migrateSection(baseline.results);
		if (baseline.apiResults) baseline.apiResults = migrateSection(baseline.apiResults);
		if (baseline.actionResults) baseline.actionResults = migrateSection(baseline.actionResults);
		if (baseline.probeResults) baseline.probeResults = migrateSection(baseline.probeResults);
		writeFileSync(baselinePath, `${JSON.stringify(baseline, null, '\t')}\n`);
		migratedBaseline = true;
	}
}

const pageCount = ciConfig.urls.length;
const actionCount = Array.isArray(ciConfig.actions) ? ciConfig.actions.length : 0;
console.log(
	`Prepared .pulse/ci.json for ${baseOrigin} (${pageCount} page URL${pageCount === 1 ? '' : 's'}, ${actionCount} action${actionCount === 1 ? '' : 's'})` +
		(migratedBaseline ? ' and localized the downloaded baseline keys' : '')
);
