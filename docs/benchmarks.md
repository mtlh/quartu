# Quartu benchmarks — pulse-audit adoption

Quartu uses [`@mtlh/pulse-audit`](https://github.com/mtlh/pulse-audit) (pinned
devDependency, bin `pulse`) the same way pulse-audit gates itself: one config
for the live web page and an actions-only self config for the CLI. Budgets are
absolute ceilings several times the measured medians, plus regression deltas
against a committed baseline — CI should only fail on a real regression.

## Configs

| File               | Scope                                                     | Baseline                              |
| ------------------ | --------------------------------------------------------- | ------------------------------------- |
| `.pulse.json`      | Deployed web page (mobile, 3 runs) + `cli-startup` action | `.pulse/baseline.json` committed      |
| `.pulse-self.json` | Actions only: `cli-startup` (no Chrome, no network)       | none committed; absolute budgets only |

Reports (`.pulse/report.*`, `.pulse-self/`) are gitignored; only the web
baseline is tracked.

## Budgets and measured values

Measured 2026-12-15 (dev machine, Node 24; web = deployed instance). Budgets
were derived with `pulse init --from <url>` then reviewed/tightened by hand.

Update (same day, #35 + baseline refresh): the web app now ships **zero
client JS** (`csr = false` in `src/routes/+layout.ts` — the UI has no
client-side interactivity; every page is SSR + native form posts). Local
pulse medians went from JS 51.4 KiB / 16 requests / 58 KiB total /
LCP 758 ms to JS 0 / 1 request / ~4.3 KiB / LCP ~637 ms on `/`, `/local`,
`/cloud`, `/runs`, `/settings`. Production scores **100 performance /
100 accessibility / 100 best-practices / 100 SEO** in Lighthouse, and —
with `static/llms.txt` plus the ARD manifest at
`src/routes/.well-known/ard.json` added in the baseline-refresh change —
100 agentic-browsing locally (verified pre-deploy; the deployed audit is
the post-merge `web` pulse job). The deployed-page budgets/baseline were
tightened in that follow-up, not in #35 itself: the `web` pulse job
audits production on push to main and races the deploy, so ceilings that
the pre-deploy build would violate must not land in the same push as the
deploy itself.

### Web (`https://quartu.matthewtlharvey.workers.dev/`)

Unauthenticated requests serve the sign-in shell (`finalUrl …/login?next=/`),
so this gates the page every visitor loads first — **not** the authenticated
dashboard, which pulse cannot reach without a session (see follow-ups below).

| Metric       | Measured |  Budget (max) | Regression |
| ------------ | -------: | ------------: | ---------: |
| LCP / FCP    |  ~960 ms |   1200 ms ea. |        20% |
| TTFB         |   ~55 ms |        800 ms |        20% |
| CLS          |        0 |          0.05 |        20% |
| TBT          |   ~10 ms |        200 ms |       warn |
| JavaScript   |      0 B |         4 KiB |        10% |
| CSS / fonts  |  0 / 0 B | 100 / 300 KiB |       warn |
| Images       |      0 B |      100000 B |        10% |
| Total weight |  5.1 KiB |        16 KiB |       warn |
| Requests     |        2 |             6 |      100%† |
| Third-party  |  0 B / 0 |             0 |       warn |
| Failed reqs  |        0 |             0 |         0% |

† Absolute ceiling is the gate: at a baseline of 2 requests the sign-in
redirect chain, one extra request is +50%, so regression is 100%.

The two debts frozen when these budgets were first set — `landmark-one-main`
a11y ×1 (no `<main>`) and 1 CSP inline-style console error — were fixed by the
UI/accessibility modernization (#32: `<main id="main">` + skip link, and
`'unsafe-hashes'` + the exact sha256 for SvelteKit's aria-live announcer in
`vite.config.ts`). Deployed audits now measure 0/0, so both budgets are
tightened to `max: 0` / `maxViolations: 0` (baseline refreshed at the same
time; the CLI size baselines also moved for the intentional cli-web-parity
command surface, #30).

### CLI (`scripts/cli-bench.mjs`, the `cli-startup` action)

Adapted from pulse-audit's own `cli-bench.mjs`: one discarded warm-up, then
7 samples per case, median cold-process wall time. `list --json` runs with an
empty temp `XDG_CONFIG_HOME` so it is offline and hermetic. Every case must
exit 0 except `unknownCmdMs`, which expects commander's exit 1.

| Metric            | Measured (median) | Budget (max) |
| ----------------- | ----------------: | -----------: |
| `versionMs`       |       ~90–105 ms† |       250 ms |
| `helpMs`          |       ~90–105 ms† |       250 ms |
| `doctorHelpMs`    |          ~130 ms† |       400 ms |
| `addHttpHelpMs`   |          ~130 ms† |       400 ms |
| `listMs`          |          ~150 ms† |       400 ms |
| `listOfflineMs`   |          ~155 ms† |       400 ms |
| `statusOfflineMs` |          ~150 ms† |       400 ms |
| `unknownCmdMs`    |          ~135 ms† |       400 ms |
| `distBytes`       |       110,347 B † |    163,840 B |
| `cliJsBytes`      |         3,545 B † |     12,288 B |

† Dev-machine medians on a loaded Windows box (bare `node -e ""` cold
start alone measures ~90 ms there); CI runners are faster. Timings drift
with machine load; the budgets, not the medians, are the contract.

`--version`/`--help` staying near bare-Node startup is the point: the
entry point (`cli/src/cli.ts`, ~3.5 KiB) answers both itself and only
dynamically imports the full program (`cli/src/main.ts`) for real
commands; inside actions, config (Zod)/client/state likewise load lazily,
and `list`/`status` skip those chunks entirely when no config/project
file exists on disk (light `cli/src/paths.ts` checks). An eager heavy
import into the entry point shows up here immediately — `cliJsBytes`
guards exactly that. In `.pulse.json` timing regression is 50% (was
100%): the absolute ceilings are the gate, the baseline delta catches
blowups above noise. `.pulse-self.json` keeps 25% — inert with no
committed baseline, meaningful for a same-machine local
`--update-baseline`. All bench cases must exit 0 except `unknownCmdMs`,
which asserts commander's exit-1 error path.

## Running

```sh
npm ci && npm --prefix cli ci

npm run bench:cli                       # builds cli/, prints bench medians (--json for JSON)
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

- Authenticated dashboard pages (`/`, `/local`, `/cloud`, `/runs`) behind
  GitHub OAuth — pulse supports cookie/header auth; needs a CI-safe session.
- Web build-output size budgets (`.svelte-kit/output`) alongside the
  deployed-page audit.
