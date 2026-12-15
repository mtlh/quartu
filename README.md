# Quartu

A personal cron control plane: every local and cloud cron in one place instead of
spread across Task Scheduler, crontabs, Cloudflare Cron Triggers and misc. services.

Two pieces, one system:

| Piece   | Where                                            | Role                                                                |
| ------- | ------------------------------------------------ | ------------------------------------------------------------------- |
| Web app | this repo (SvelteKit on Cloudflare Workers + D1) | Home `/`, dashboard `/overview`, `/local`, `/cloud`, run history    |
| CLI     | [`cli/`](cli/README.md) — `@mtlh/quartu` on npm  | Setup-driven per machine: discover native crons, sync, run + report |

Quartu is **registry-first**: the web app never executes commands on your machines.
A machine token authorises sync/run-reporting for that machine, registry reads, and HTTP-job
management (single-owner instance) — never remote execution of local commands.
See [docs/quartu-plan.md](docs/quartu-plan.md) for the full design, security rules and roadmap.

## Status

- ✅ Phases 0–4: D1 schema + token auth + `/api/v1` sync API, dashboard (overview / local / cloud / runs / settings), CLI `init`/`doctor`/`scan`/`sync`/`list`/`run`/`install`/`uninstall`/`import-cloudflare`/`prune`, HTTP jobs executed by the `quartu-cron` Worker every minute, optional failure webhook (`QUARTU_ALERT_WEBHOOK_URL` secret)
- ✅ CLI ↔ web parity: the CLI is a second access point to the same registry — server-backed `list`/`show`/`status`/`machines`/`runs`, `add` (local `.quartu.json` job, optional `--install`/`--sync`), `add-http` (web `/cloud` form twin via `POST /api/v1/http/jobs`), `enable`/`disable` (web toggle), `delete`; read/manage endpoints under `/api/v1/jobs|runs|machines` share one validation code path with the web (`validateHttpJob` in `src/lib/http-job.ts`, re-exported from `src/lib/server/db.ts`)
- ✅ Extended cron dialect (web parser `src/lib/cron.ts` + CLI copy `cli/src/cron.ts`, kept in parity): 5 fields with JAN–DEC / SUN–SAT names anywhere a number is allowed, `@yearly`/`@annually`/`@monthly`/`@weekly`/`@daily`/`@midnight`/`@hourly` aliases, `?` in day-of-month/day-of-week, dom `L` / `<day>W`, dow `<weekday>L` / `<weekday>#<n>` — all running through matching, next-run previews (incl. timezone/DST) and CLI `install` normalisation. 6/7-field seconds/year forms stay explicitly rejected: execution granularity is 1 minute, so second-level schedules cannot be honoured honestly. Full matrix in [cli/README.md](cli/README.md#cron-expressions)
- ✅ HTTP job options (migration `0004`, apply before deploying the Worker/web): per-job request **headers** (stored in D1, redacted on every read path, https-only), per-job fetch **timeout** (default 60s), optional **expected body prefix** for body-aware success, and idempotent **upsert-by-name** `add-http` (`--if-not-exists` to leave existing jobs untouched) for scripted setup/migrations
- ✅ HTTP jobs beyond bare GET (migration `0005`, apply before deploying the Worker/web): per-job **method** (GET/POST/PUT/PATCH/DELETE/HEAD, default GET), optional **request body** (text sent as-is, max 16 KiB, https-only, stored in D1 and redacted on every read path like header values — only a "set" indicator is shown) and optional **expected exact status**. Defaults preserve the legacy semantics exactly (GET, no body, 2xx/3xx + body-prefix check). Arbitrary shell/container execution in the cloud remains a non-goal by platform design: Cloudflare Workers cannot run local commands, so cloud execution stays HTTP-only
- ✅ Deployed: https://quartu.matthewtlharvey.workers.dev + `quartu-cron` Worker (remote D1 created + migrated, owner secret set). Local discovery is **opt-in**: only `\Quartu\…` Task Scheduler tasks on Windows (created manually there or via `quartu install`) plus `.quartu.json` project jobs are synced — the registry starts empty.
- ✅ Linux/macOS machines: `scan`/`sync`/`install`/`uninstall`/`doctor`/`run` work via the **user crontab** (the common denominator on both OSes). Quartu-owned lines are tagged `# quartu:<segment>` (registry `nativeId` `quartu:<segment>`); only tagged lines are discovered/replaced/removed, everything else in the crontab is untouched. systemd user timers / launchd are deliberate non-backends.
- ✅ Governance & observability (migration `0006`): secret-free **audit trail** of registry mutations (Settings page + `GET /api/v1/audit`), hourly **run retention** in the `quartu-cron` Worker (`QUARTU_RUN_RETENTION_DAYS`, default 90, `0` disables; a job's latest run is never deleted), trailing-30-day **run statistics** (count / success rate / avg + max duration) on the overview, job page, run history, `quartu status`/`show` and `GET /api/v1/stats`, **per-cron time-series graphs** (response-time/duration per run + success rate per day over the last 30 days, hand-rolled SVG with a data-table fallback, on the job page and overview; hourly buckets via `?bucket=hour`; CLI `show`/`status` print sparkline trends), and versioned **registry export/import** (`GET /api/v1/export`, Settings download, `quartu export|import` — header values and commands excluded by design; import recreates HTTP jobs and honestly skips local/cloud rows). No Prometheus/OTel exporter: the JSON stats/audit APIs are the documented interface.

## Web app

Requires Node ≥ 22.12.

```sh
npm install
npm run dev        # http://localhost:5173 (demo data until D1 is bound + a machine syncs)
npm run build      # production build (Cloudflare adapter)
npm run preview    # serve the built Worker with wrangler dev on :4173
npm run check      # wrangler types + svelte-check
npm run lint       # prettier + eslint
```

### Database (one-time)

Already done for the hosted instance (database_id in `wrangler.jsonc`). To recreate elsewhere:

```sh
npx wrangler d1 create quartu   # put the returned database_id in wrangler.jsonc
npx wrangler d1 migrations apply quartu --remote
# GitHub OAuth secrets (web login): QUARTU_GITHUB_CLIENT_ID / QUARTU_GITHUB_CLIENT_SECRET
# / QUARTU_ALLOWED_GITHUB_USERS — see .dev.vars.example for setup
```

Local dev D1: `npx wrangler d1 migrations apply quartu --local` (state in `.wrangler/`).
Web sign-in is GitHub OAuth (allow-listed usernames) with hashed, revocable sessions;
copy `.dev.vars.example` to `.dev.vars` for local values (`QUARTU_ALLOW_OPEN=1` enables
no-login local demo). Machine tokens are created in **Settings** and shown once — copy them into the CLI setup below.

## CLI

```sh
cd cli && npm install && npm run build   # or: npx @mtlh/quartu (once published)
node cli/dist/cli.js init --server https://your-quartu.example.com --token qt_... --name my-pc --from task-scheduler
quartu doctor
quartu scan          # preview discovered Task Scheduler tasks (read-only)
quartu sync          # push the snapshot to the registry
quartu list --json
quartu run <id>      # execute a job locally, capture output, report the run
```

Full CLI docs, exit codes and security notes: [cli/README.md](cli/README.md).

## Stack

- SvelteKit 3 + Svelte 5 (runes), TypeScript, SSR via `@sveltejs/adapter-cloudflare`
- Cloudflare D1 for machines / jobs / runs / api_tokens (`migrations/`)
- CLI modelled on `@mtlh/pulse-audit`: Commander + Zod + tsup, single config file,
  `--json` machine-readable stdout, exit codes 0/1/2, `${QUARTU_*}`-only env expansion

## Deploying

Releases are automatic: merging to `main` runs
[`.github/workflows/release.yml`](.github/workflows/release.yml), which

- **npm:** publishes `@mtlh/quartu` when `cli/` code changes — **minor bump by
  default** (`0.1.0` → `0.2.0` → …), with the bump committed back to `main`.
  Contract-breaking **major** cuts are manual: Actions → Release → Run workflow
  with `bump=major`, or set an unpublished version in `cli/package.json` +
  `CLI_VERSION` in `cli/src/config.ts` and merge (unpublished versions release
  as-is), or push a matching `cli-v<version>` tag.
- **Cloudflare:** applies D1 migrations (`--remote`), builds and deploys the web
  Worker when web inputs change, and deploys `quartu-cron` when `workers/cron/**`
  changes. Manual fallback: `npm run build && npx wrangler deploy` and
  `npx wrangler deploy -c workers/cron/wrangler.jsonc`.

Required repository secrets (the workflow fails loudly naming any missing):

- `NPM_TOKEN` — npm automation token with publish rights to the `@mtlh` scope
- `CLOUDFLARE_API_TOKEN` — account token with Workers Scripts Edit, Workers
  Assets Edit, and D1 Edit (Account resource)
- `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account id

Keep the GitHub Action as the only automatic production deployer: if Workers
Builds Git integration auto-deploys on push too, disable it in the dashboard
(Workers & Pages → quartu → Settings → Builds) to avoid double deploys.
Remember to set the GitHub OAuth secrets on the web Worker itself.

## Performance benchmarks (pulse-audit)

This repo is gated by [`@mtlh/pulse-audit`](https://github.com/mtlh/pulse-audit):
`.pulse.json` budgets the deployed public pages (`/` home + `/login`, mobile,
3 runs, committed baseline in `.pulse/baseline.json`) and, via four command
actions (`scripts/cli-bench.mjs` suites), the full CLI surface — every
command's `--help` and startup (`cli-help`), offline success paths
(`cli-offline`), per-command error paths with asserted exit codes
(`cli-errors`), and every `cli/dist` entry-chunk size (`cli-size`).
`.pulse-self.json` is the actions-only config CI runs on every PR
(`.github/workflows/pulse.yml`); the full web audit runs on push to `main`.
Budgets are ceilings several times the measured medians (web LCP ~990 ms /
JS ~53 KiB client-nav runtime with SSR first paint; CLI startup ~100 ms,
`cli/dist` ~100 KiB at 0.2.0). Details, measured tables and update flow:
[docs/benchmarks.md](docs/benchmarks.md).

```sh
npm run bench:cli                    # CLI medians (builds cli/ first)
npx pulse audit -c .pulse-self.json  # PR gate, locally
npx pulse audit                      # web + CLI vs baseline (needs Chrome)
```

## Security

See [SECURITY.md](SECURITY.md). Key rules: tokens are hashed at rest; a machine
token can only sync/report for its own machine (plus single-owner registry reads and HTTP-job
management); HTTP-job header values **and request bodies** are stored in D1 (the cron Worker must
send them) but are redacted on every API/UI/CLI read path (only a "set" indicator is shown) and
header-/body-bearing jobs require https; the audit trail records actor/action/target/summary only —
never header values, bodies, commands, run output or token material — and registry exports exclude
header values, request bodies and token hashes; local sync is metadata-only —
job commands (only a SHA-256 fingerprint is uploaded) and run output never
leave your machine, so the registry knows names/schedules/status but not what
your jobs actually run; job commands are never pushed and executed remotely;
`${QUARTU_*}` secret values are resolved locally at run time and never synced.
