# Quartu benchmarks — pulse-audit adoption

Quartu uses [`@mtlh/pulse-audit`](https://github.com/mtlh/pulse-audit) (pinned
devDependency, bin `pulse`) the same way pulse-audit gates itself: one config
for the live web page and an actions-only self config for the CLI. Budgets are
absolute ceilings several times the measured medians, plus regression deltas
against a committed baseline — CI should only fail on a real regression.

## Configs

| File               | Scope                                                                 | Baseline                              |
| ------------------ | --------------------------------------------------------------------- | ------------------------------------- |
| `.pulse.json`      | Deployed web pages `/` + `/login` (mobile, 3 runs) + four CLI actions | `.pulse/baseline.json` committed      |
| `.pulse-self.json` | Actions only: the four CLI actions (no Chrome, no network)            | none committed; absolute budgets only |

Reports (`.pulse/report.*`, `.pulse-self/`) are gitignored; only the web
baseline is tracked.

### All-pages Lighthouse gate (local, demo mode)

Pulse audits the two public pages on the deployed instance. The authenticated
dashboard is gated locally by `scripts/lighthouse-audit.mjs`
(`npm run lighthouse:audit`): against a local preview with
`QUARTU_ALLOW_OPEN=1` (demo data), it audits every route — `/`, `/login`,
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
Budgets/baseline were loosened back to (tightened versions of) the
pre-zero-JS ceilings in the same change — the `web` pulse job audits
production on push to main, where the old zero-JS page passes the looser
ceilings trivially and the new page passes against the refreshed
baseline, so either side of the deploy race is green. The deployed
audit remains the post-merge `web` pulse job.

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

† Timing baselines are the last deployed measurements (zero-JS era
login page); size/request baselines are from the local production build
of the CSR app (deterministic per commit, and the dashboard page is the
heavier of the two). Absolute ceiling is the gate for requests: at a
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
load; a doubling is a real regression). `.pulse-self.json` keeps 25% — inert with no
committed baseline, meaningful for a same-machine local
`--update-baseline`. Exit codes are asserted per case: 0 for
success/help paths, 1 for commander usage errors, 2 for config and
not-found failures.

## Running

```sh
npm ci && npm --prefix cli ci

npm run bench:cli                       # builds cli/, prints bench medians (--json for JSON)
npm run lighthouse:audit                # all routes vs local preview demo server, median-of-3 must be 100×4
npx pulse audit -c .pulse-self.json     # the PR gate, locally
npx pulse audit                         # web + CLI vs committed baseline (needs Chrome + cli/dist)
npx pulse doctor                        # environment verdict

npx pulse audit --update-baseline       # after an intentional change: review the diff,
                                        # tighten budgets in .pulse.json, commit all three
npx pulse baseline prune                # after removing a URL from the config
```

## CI (`.github/workflows/pulse.yml`)

- `cli-perf` — every PR and push to main: builds `cli/dist`, runs
  `.pulse-self.json`. No baseline, absolute ceilings only.
- `web` — push to main / manual dispatch only: installs Chrome, runs
  `pulse doctor --skip-network`, then the full `.pulse.json` audit against
  the committed baseline. It audits the **deployed** site, so on PRs it
  would only measure production; the local equivalent is `npx pulse audit`.

## Follow-ups (deliberately out of scope here)

- Authenticated dashboard pages (`/overview`, `/local`, `/cloud`, `/runs`) behind
  GitHub OAuth — pulse supports cookie/header auth; needs a CI-safe session.
- Web build-output size budgets (`.svelte-kit/output`) alongside the
  deployed-page audit.
