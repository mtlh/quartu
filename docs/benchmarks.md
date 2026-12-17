# Quartu benchmarks — pulse-audit adoption

Quartu uses [`@mtlh/pulse-audit`](https://github.com/mtlh/pulse-audit)
(pinned devDependency `0.4.0`, bin `pulse`) as its regression gate, following
pulse-audit's [CI guide](https://github.com/mtlh/pulse-audit/blob/main/docs/ci.md):
one config audits the two public web pages and the CLI benchmark actions
against absolute ceilings plus regression deltas from the CI baseline artifact
recorded on `main` — CI should only fail on a real regression.

## Configs

| File          | Scope                                                        | Baseline                                                  |
| ------------- | ------------------------------------------------------------ | --------------------------------------------------------- |
| `.pulse.json` | Web pages `/` + `/login` (mobile, 3 runs) + four CLI actions | CI `pulse-baseline` artifact recorded from `main`'s build |

The committed `.pulse.json` keeps canonical production URLs for manual and
ad-hoc audits. CI never contacts them: both Pulse workflows run
`node scripts/prepare-pulse-ci.mjs`, which generates `.pulse/ci.json` with every
page, API and UI target rewritten to the full local stack
(`http://127.0.0.1:4173`, served by `npm run preview:ci`). Progress lines,
reports and recorded baseline keys therefore all name the local origin, and
main and PR audits compare identical origins. The script also migrates any
previously downloaded baseline's canonical keys and entry URLs to the same
local origin, so an artifact captured before this change stays comparable under
`--require-baseline`. Reports and baselines under `.pulse/` are gitignored; no
baseline is committed to git.

### All-pages Lighthouse gate (local, demo mode)

Pulse audits the two public pages on the deployed instance as a smoke check.
The authenticated dashboard is gated locally by `scripts/lighthouse-audit.mjs`
(`npm run lighthouse:audit`): against a local preview with
`QUARTU_ALLOW_OPEN=1` (demo data; e.g.
`npm run preview -- --var QUARTU_ALLOW_OPEN:1`), it audits every route — `/`, `/login`,
`/overview`, `/local`, `/cloud`, `/runs`, `/settings`, `/jobs/demo-1`,
`/jobs/demo-5` — 3 runs each (mobile emulation), and **fails unless the
median score is 100 in all four categories** (performance, accessibility,
best practices, SEO). Median-of-3 matches pulse: on a loaded dev machine a
single run's TBT jitters ±1 category point, so the median is the verdict and
individual runs are printed for diagnosis. `--runs 1` for a quick check,
`--base <url>` to audit a deployed URL (authed routes then measure the
`/login` redirect signed-out). Reports land in `.lh-reports/` (gitignored).

Two changes keep the dashboard in the 100 tier with CSR on:

- **Fixed table layout.** `table.jobs` uses `table-layout: fixed` with a
  per-table `<colgroup>` (widths in `app.css`, never inline styles — the CSP
  `style-src` allowlist would block them). Auto layout made the browser
  measure every cell of these wide, nowrap-heavy tables before first paint:
  `/overview` carried a ~170 ms long task (performance 97–98). Fixed layout
  sizes columns from the colgroup alone; `/overview` TBT dropped to
  ~60–80 ms. Corollary: cells rely on `overflow-wrap: anywhere` instead of
  column growth, and `.job-cron`/`time` no longer use `nowrap`, so long
  native schedules wrap (at the 42rem minimum width on mobile, where tables
  scroll horizontally anyway).
- **Accessibility beyond the automated checks.** The cloud create-form
  `<summary>` previously had `aria-label="Toggle new HTTP job form"`, which
  does not contain its visible text (WCAG 2.5.3 label-in-name; Lighthouse
  `label-content-name-mismatch` failed while the weighted category still
  rounded to 100) — now the accessible name comes from the visible content.
  Form fields are `<div class="field">` + a `<label>` containing only the
  field head, with help text referenced solely via `aria-describedby`, so
  accessible names are not polluted by help text. `--border-strong` was
  darkened to ≥3:1 against every adjacent surface (WCAG 1.4.11 non-text
  contrast for input/button boundaries; all text pairings were already
  ≥4.5:1 in both colour schemes — verified numerically, including the
  10%-tint status-badge backgrounds). A flush-card hint on Settings
  (`.card--table > .hint` had no padding) is fixed, and `+error.svelte`
  replaces SvelteKit's bare default error page with a titled, linked one.

## Budgets and measured values

Measured 2026-12-15 (dev machine, Node 24; web = deployed instance). Budgets
were derived with `pulse init --from <url>` then reviewed/tightened by hand.
CI records its baseline from `main`'s local production build served on
`http://127.0.0.1:4173`, and PRs audit the same local stack and origin against
that artifact.

History: #35 shipped **zero client JS** (`csr = false`) for a
month — fastest possible first load, but every navigation was a full-page
reload: white flash, scroll/focus reset and a heavy content shift between
pages. That trade was reversed (`refactor/svelte-navigation`): CSR is
back on and navigation is SvelteKit client-side routing. First paint is
still SSR (inline CSS, system fonts, no images), so the 100-tier timing
metrics hold — local production-build pulse medians (3 runs, mobile):
LCP ~765 ms, FCP ~765 ms, TTFB ~23 ms, CLS 0, TBT ~51 ms, JS 52.9 KiB,
17 requests, 59.9 KiB total, 0 console errors, 0 a11y violations — and a
full local Lighthouse run scored **100 performance / 100 accessibility /
100 best-practices / 100 SEO / 100 agentic-browsing** (repeat perf-only
runs on the loaded dev box varied 96–100 on TBT; pulse's 3-run medians
stayed well inside every 100-point threshold). In return, page changes
swap `<main>` in place in the persistent shell: the old page stays until
the new data is ready (hover-preloaded via
`data-sveltekit-preload-data="hover"`), the nav marker reacts to the
click before the URL commits (URL + content then commit together), form
posts are `use:enhance`d, and `scrollbar-gutter: stable` stops width
shifts between pages of different heights. No view-transition crossfade:
its top-layer snapshot swallowed rapid second clicks in testing.
Budgets were loosened back to (tightened versions of) the pre-zero-JS
ceilings in the same change. With the local `main`/PR baseline workflows
below, both sides of a comparison measure the same production build on the
same runner class, so absolute ceilings and regression deltas gate the local
builds. CI does not audit deployed production: the main baseline run also
compares against the previous main baseline artifact for a report-only trend
(never a gate), and an ad-hoc production check stays a manual local command.

### Web (`https://quartu.matthewtlharvey.workers.dev/`)

Both URLs are public first-load surfaces: `/` is the home screen and
`/login` the sign-in shell, so together they gate every page a
signed-out visitor can load — **not** the authenticated dashboard
(`/overview`, `/local`, …), which pulse cannot reach without a session
(see follow-ups below).

| Metric       | Measured |  Budget (max) | Regression |
| ------------ | -------: | ------------: | ---------: |
| LCP / FCP    | ~960 ms† |   1200 ms ea. |        20% |
| TTFB         |  ~55 ms† |        800 ms |        20% |
| CLS          |        0 |          0.05 |        20% |
| TBT          |   ~51 ms |        200 ms |       warn |
| JavaScript   | 52.9 KiB |        60 KiB |        10% |
| CSS / fonts  |  0 / 0 B | 100 / 300 KiB |       warn |
| Images       |      0 B |      100000 B |        10% |
| Total weight | 59.9 KiB |       100 KiB |       warn |
| Requests     |       17 |            24 |      100%† |
| Third-party  |  0 B / 0 |             0 |       warn |
| Failed reqs  |        0 |             0 |         0% |

† Measurements listed here were taken during adoption (timings on the
deployed instance, sizes from the local production build). CI baseline
entries are now recorded from `main`'s local production build served on
`127.0.0.1:4173`, and PRs audit the same local path against that artifact.
Absolute ceilings remain the gate for requests and absolute budgets; at a
baseline of 17, one extra request is small, so regression stays 100%.

The two debts frozen when these budgets were first set — `landmark-one-main`
a11y ×1 (no `<main>`) and 1 CSP inline-style console error — were fixed by the
UI/accessibility modernization (#32: `<main id="main">` + skip link, and
`'unsafe-hashes'` + the exact sha256 for SvelteKit's aria-live announcer in
`vite.config.ts`). Deployed audits now measure 0/0, so both budgets are
tightened to `max: 0` / `maxViolations: 0` (baseline refreshed at the same
time; the CLI size baselines also moved for the intentional cli-web-parity
command surface, #30).

### CLI (`scripts/cli-bench.mjs`, the `cli-help` / `cli-offline` / `cli-errors` / `cli-size` actions)

Adapted from pulse-audit's own `cli-bench.mjs`: one discarded warm-up, then
7 samples per case (3 for the slow schtasks probes), median cold-process
wall time. Runs with an empty temp `XDG_CONFIG_HOME` so it is offline and
hermetic, and every case needs no server. Coverage is total: each of the
19 commands (plus the `create-http`/`rm` aliases) has a `--help` case in
`cli-help` and at least one executable case elsewhere — success paths in
`cli-offline` (local `list`/`status` fallbacks, dry-runs, `scan`,
`doctor`), exit-code/error paths in `cli-errors` (unknown command/option,
missing args/options, invalid cron, no-config/not-found per command).
Exit codes are asserted per case (0 success, 1 commander usage, 2
config/not-found). `cli-size` budgets every `cli/dist` entry chunk by
module prefix plus total size and file count, so no lazy chunk can
balloon unseen. `npm run bench:cli` runs `--suite all`.

| Metric                          |  Measured (median) |              Budget (max) |
| ------------------------------- | -----------------: | ------------------------: |
| `versionMs` / `helpMs`          |        ~90–105 ms† |                    250 ms |
| every `<cmd>HelpMs`             |       ~110–135 ms† |                400 ms ea. |
| `list*` / `status*` executable  |       ~115–160 ms† |                    600 ms |
| every `cli-errors` case         |        ~90–180 ms† |                    400 ms |
| `doctorExecMs` (schtasks probe) |       ~1,000 ms† ‡ |           5,000 ms (warn) |
| `scanMs` (schtasks probe)       |       ~2,500 ms† ‡ |          15,000 ms (warn) |
| `distBytes`                     |        149,411 B † |                 163,840 B |
| `cliJsBytes`                    |          3,815 B † |                  12,288 B |
| `mainBytes` (largest chunk)     |         63,532 B † |                  98,304 B |
| other entry chunks              | 257–8,107 B each † | 2–20 KiB ea. (see config) |
| `chunkBytes` (shared `chunk-*`) |         33,130 B † |                  40,960 B |
| `fileCount`                     |                 24 |                        24 |

† Dev-machine medians on a loaded Windows box (bare `node -e ""` cold
start alone measures ~90 ms there); CI runners are faster. Timings drift
with machine load; the budgets, not the medians, are the contract.
‡ `doctor`/`scan` probe the native scheduler (`schtasks /query` on Windows —
seconds there; `crontab -l` on Linux/macOS). Both are sampled 3×, budgeted
as warnings.

`--version`/`--help` (and now every subcommand `--help`) staying near
bare-Node startup is the point: the
entry point (`cli/src/cli.ts`, ~3.5 KiB) answers both itself and only
dynamically imports the full program (`cli/src/main.ts`) for real
commands; inside actions, config (Zod)/client/state likewise load lazily,
and `list`/`status` skip those chunks entirely when no config/project
file exists on disk (light `cli/src/paths.ts` checks). An eager heavy
import into the entry point shows up here immediately — `cliJsBytes`
guards exactly that. In `.pulse.json` timing regression is 100%: the
absolute ceilings are the gate, and the baseline delta only catches
blowups above the noise floor (a 90 ms median swings ±50% with machine
load; a doubling is a real regression). Exit codes are asserted per case: 0 for
success/help paths, 1 for commander usage errors, 2 for config and
not-found failures.

## Running

```sh
npm ci && npm --prefix cli ci

npm run bench:cli                       # builds cli/, prints bench medians (--json for JSON)
npm run lighthouse:audit                # all routes vs local preview demo server, median-of-3 must be 100×4
npm run preview:ci                      # built Worker preview on 127.0.0.1:4173 (used by Pulse CI)
npx pulse audit --base-url http://127.0.0.1:4173 --require-baseline
                                        # PR gate locally (needs Chrome + cli/dist)
npx pulse doctor                        # environment verdict

node scripts/prepare-pulse-ci.mjs       # generate .pulse/ci.json for local CI targets
npx pulse audit --config .pulse/ci.json --update-baseline --fail-on none
                                        # local baseline refresh on the local URLs
npx pulse baseline prune                # after removing a URL from the config
```

## CI

- `.github/workflows/pulse-baseline.yml` — push to `main` and manual
  `workflow_dispatch`: the **only** baseline writer. Downloads the previous
  successful main baseline first for delta tracking, generates `.pulse/ci.json`
  with `scripts/prepare-pulse-ci.mjs` (all targets on the full local stack at
  `http://127.0.0.1:4173`; legacy baseline keys migrated to the same origin),
  builds `main`'s production web bundle and `cli/dist`, serves them locally with
  `npm run preview:ci`, audits with `--config .pulse/ci.json --update-baseline
--fail-on none` (capture only, never gates `main`), and uploads
  `.pulse/baseline.json` as the `pulse-baseline` artifact.
- `.github/workflows/pulse-pr.yml` — every `pull_request` (permissions
  `contents: read`, `actions: read`): downloads the latest successful
  `pulse-baseline` artifact from `main` (fails fast if none), generates the
  same local `.pulse/ci.json` and migrates baseline keys, builds the PR head's
  production web bundle and `cli/dist`, serves them locally with
  `npm run preview:ci`, and audits with `--config .pulse/ci.json
--require-baseline --summary --github-output` (never `--update-baseline` or
  `--no-fail`), failing on regressions or new accessibility debt. Uploads
  `.pulse/report.html` even on failure. The CLI actions are part of
  `.pulse.json`, so this single gate covers both web pages and CLI benchmarks
  (the old CLI-only job and `.pulse-self.json` were removed).
- There is no CI audit of deployed production: local main and PR builds on the
  same local origin and port are the only comparison environment. Run
  `npx pulse audit` locally for an ad-hoc production smoke check against
  absolute budgets only.

## Follow-ups (deliberately out of scope here)

- Authenticated dashboard pages (`/overview`, `/local`, `/cloud`, `/runs`) behind
  GitHub OAuth — pulse supports cookie/header auth; needs a CI-safe session.
- Web build-output size budgets (`.svelte-kit/output`) alongside the Pulse
  page and CLI audits.
