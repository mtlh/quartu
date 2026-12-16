// Lighthouse gate: every web page must score 100 in all four categories
// (performance, accessibility, best practices, SEO) on mobile emulation.
//
// Usage:
//   npm run build && npm run preview        # demo server on :4173 (needs
//                                            # QUARTU_ALLOW_OPEN=1 in .dev.vars)
//   npm run lighthouse:audit                 # audit all routes on :4173
//   node scripts/lighthouse-audit.mjs --runs 1 --base https://quartu.example.com
//                                            # quicker / deployed-URL audit
//                                            # (authed routes redirect to
//                                            # /login signed-out; their scores
//                                            # then describe the login page)
//
// Each route is audited --runs times (default 3, like pulse-audit) and the
// verdict uses the median score per category, so a single load spike on a
// busy machine does not flake the gate. Chrome is found via CHROME_PATH,
// else Lighthouse's own discovery. Reports (JSON) are kept in .lh-reports/.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const baseArg = args.indexOf('--base');
const base =
	(baseArg >= 0 ? args[baseArg + 1] : process.env.LIGHTHOUSE_BASE) ?? 'http://localhost:4173';
const runsArg = args.indexOf('--runs');
const runs = Math.max(1, Number(runsArg >= 0 ? args[runsArg + 1] : 3) || 3);

const routes = [
	'/',
	'/login',
	'/overview',
	'/local',
	'/cloud',
	'/runs',
	'/settings',
	'/jobs/demo-1',
	'/jobs/demo-5'
];
const categories = ['performance', 'accessibility', 'best-practices', 'seo'];
const outDir = join(root, '.lh-reports');
mkdirSync(outDir, { recursive: true });

// Invoke the CLI entry directly with Node: spawning the .bin/*.cmd shim is
// blocked on Windows (EINVAL) and the shim path differs by platform anyway.
const lighthouseCli = join(root, 'node_modules', 'lighthouse', 'cli', 'index.js');

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
};

let failedRoutes = 0;
for (const route of routes) {
	const url = new URL(route, base).href;
	const perCategory = Object.fromEntries(categories.map((c) => [c, []]));
	const imperfect = new Set();
	let completed = 0;
	for (let run = 1; run <= runs; run++) {
		const name = `${route === '/' ? 'home' : route.replace(/\//g, '-').replace(/^-/, '')}${runs > 1 ? `-r${run}` : ''}`;
		const out = join(outDir, `${name}.json`);
		try {
			execFileSync(
				process.execPath,
				[
					lighthouseCli,
					url,
					'--output=json',
					`--output-path=${out}`,
					'--quiet',
					'--chrome-flags=--headless=new --no-sandbox',
					`--only-categories=${categories.join(',')}`
				],
				{ cwd: root, stdio: 'pipe', env: process.env }
			);
		} catch {
			console.error(`     ${route} run ${run}: lighthouse did not complete`);
			continue;
		}
		const report = JSON.parse(readFileSync(out, 'utf8'));
		const scores = categories.map((c) => Math.round((report.categories[c]?.score ?? 0) * 100));
		if (scores.every((s) => s === 0)) {
			console.error(`     ${route} run ${run}: lighthouse errored (no scores)`);
			continue;
		}
		completed++;
		categories.forEach((c, i) => perCategory[c].push(scores[i]));
		const metrics = [
			`LCP ${report.audits['largest-contentful-paint']?.displayValue ?? '?'}`,
			`CLS ${report.audits['cumulative-layout-shift']?.displayValue ?? '?'}`,
			`TBT ${report.audits['total-blocking-time']?.displayValue ?? '?'}`
		].join(' · ');
		console.log(
			`     ${route} run ${run} ${JSON.stringify(Object.fromEntries(categories.map((c, i) => [c, scores[i]])))} ${metrics}`
		);
		if (scores.some((s) => s !== 100)) {
			for (const [id, audit] of Object.entries(report.audits)) {
				if (audit.score !== null && audit.score < 1)
					imperfect.add(
						`${id} (${audit.score}) ${audit.title} ${audit.displayValue ?? ''}`.trimEnd()
					);
			}
		}
	}
	if (completed === 0) {
		console.error(`FAIL ${route}: no completed runs`);
		failedRoutes++;
		continue;
	}
	const medians = Object.fromEntries(categories.map((c) => [c, median(perCategory[c])]));
	const bad = categories.filter((c) => medians[c] !== 100);
	console.log(
		`${bad.length ? 'FAIL' : 'ok  '} ${route} median ${JSON.stringify(medians)} (${completed}/${runs} runs)`
	);
	if (bad.length) {
		failedRoutes++;
		for (const line of imperfect) console.log(`     ${line}`);
	}
}

if (failedRoutes > 0) {
	console.error(`\n${failedRoutes} route(s) below 100 (median). Reports in ${outDir}`);
	process.exit(1);
}
console.log(`\nAll routes scored 100 across performance, accessibility, best practices and SEO.`);
