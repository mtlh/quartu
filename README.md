# Quartu

> **Every cron you own, in one place.**

Quartu is a personal cron control plane: local jobs on your machines and HTTP jobs in the
cloud, synced into one registry you can browse from a web dashboard or the CLI — instead of
being spread across Task Scheduler, crontabs, Cloudflare Cron Triggers and misc. services.

**Live instance:** [quartu.matthewtlharvey.workers.dev](https://quartu.matthewtlharvey.workers.dev)
· **CLI on npm:** [`@mtlh/quartu`](https://www.npmjs.com/package/@mtlh/quartu)
(`npx @mtlh/quartu …`)

## How it works

Quartu is **registry-first**: the web app never executes commands on your machines. Machines
sync job _metadata_ in and report runs back; local jobs execute locally, and cloud jobs are
HTTP requests fired on schedule by a Cloudflare Worker.

| Piece                | Where                                            | Role                                                              |
| -------------------- | ------------------------------------------------ | ----------------------------------------------------------------- |
| Web app              | This repo (SvelteKit on Cloudflare Workers + D1) | Dashboard: overview, local/cloud jobs, run history, settings      |
| CLI                  | [`cli/`](cli/README.md) — `@mtlh/quartu` on npm  | Per-machine setup: discover native crons, sync, run + report      |
| `quartu-cron` Worker | [`workers/cron/`](workers/cron/)                 | Fires HTTP jobs every minute, applies run retention, sends alerts |

A machine token authorises sync/run-reporting for that machine, registry reads, and HTTP-job
management (single-owner instance) — never remote execution of local commands. See
[docs/quartu-plan.md](docs/quartu-plan.md) for the full design and security rules.

## Features

- **Local jobs, everywhere you have them** — opt-in discovery of `\Quartu\…` Task Scheduler
  tasks on Windows and `# quartu:<segment>`-tagged user-crontab lines on Linux/macOS, plus
  project jobs from a `.quartu.json` file. Nothing outside Quartu's own namespaces is ever
  discovered, replaced or removed, and the registry starts empty.
- **Cloud HTTP jobs** — URLs pinged on a cron schedule by the `quartu-cron` Worker: any
  method (GET/POST/PUT/PATCH/DELETE/HEAD), optional request body and headers, per-job
  timeout, and optional expected status or body prefix. Create them from the web form or
  `quartu add-http` (idempotent upsert-by-name for scripted setup).
- **Cloudflare crons** — `quartu import-cloudflare` scans wrangler configs and registers
  their Cron Triggers in the same registry.
- **One registry, two front doors** — the CLI mirrors the web: `list`/`show`/`status`/
  `machines`/`runs`, `add`/`add-http`/`enable`/`disable`/`delete`, and `export`/`import`
  work the same from either side, sharing one validation code path.
- **Extended cron dialect** — 5 fields with `JAN`–`DEC` / `SUN`–`SAT` names, `@daily`-style
  aliases, `?`, dom `L`/`<day>W`, and dow `<weekday>L`/`<weekday>#<n>`, in the web parser and
  the CLI alike, with next-run previews (including timezone/DST). Second-level (6/7-field)
  schedules are explicitly rejected: execution granularity is one minute. Full matrix in
  [cli/README.md](cli/README.md#cron-expressions).
- **Observability** — trailing-30-day run statistics (count, success rate, avg/max duration),
  per-cron time-series graphs in the web UI and sparklines in the CLI, a secret-free audit
  trail of registry changes, hourly run retention (default 90 days, never the latest run),
  versioned registry export/import, and an optional failure webhook
  (`QUARTU_ALERT_WEBHOOK_URL`).

## Quick start

1. Sign in to your Quartu instance and create a machine token in **Settings** (shown once).
2. On each machine, set up and sync the CLI:

   ```sh
   npx @mtlh/quartu init --server https://your-quartu.example.com --token qt_... --name my-pc --from task-scheduler
   # Linux/macOS: --from crontab
   quartu doctor   # one-screen verdict: config, scheduler, server, last sync
   quartu scan     # preview the opt-in native jobs it would sync (read-only)
   quartu sync     # push the snapshot to the registry
   ```

3. Add jobs, locally or in the cloud:

   ```sh
   quartu add nightly-backup --name "Nightly backup" --cron "0 3 * * *" --cmd backup.cmd --install --sync
   quartu add-http health-ping --url https://example.com/healthz --cron "*/15 * * * *"
   quartu list --json
   quartu status
   quartu run <id>   # execute locally, show output locally, report exit code + timing
   ```

Full command reference, exit codes and security notes: [cli/README.md](cli/README.md).

## Self-hosting / local development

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
```

Local dev D1: `npx wrangler d1 migrations apply quartu --local` (state in `.wrangler/`).

Web sign-in is GitHub OAuth (allow-listed usernames) with hashed, revocable sessions. Copy
`.dev.vars.example` to `.dev.vars` for local values (`QUARTU_ALLOW_OPEN=1` enables no-login
local demo); production needs `QUARTU_GITHUB_CLIENT_ID`, `QUARTU_GITHUB_CLIENT_SECRET` and
`QUARTU_ALLOWED_GITHUB_USERS` set on the Worker.

## Stack

- SvelteKit 3 + Svelte 5 (runes), TypeScript, SSR via `@sveltejs/adapter-cloudflare`
- Cloudflare D1 for machines / jobs / runs / tokens / audit (`migrations/`)
- CLI modelled on `@mtlh/pulse-audit`: Commander + Zod + tsup, single config file,
  `--json` machine-readable stdout, exit codes 0/1/2, `${QUARTU_*}`-only env expansion

## Deploying

Releases are automatic: merging to `main` runs
[`.github/workflows/release.yml`](.github/workflows/release.yml), which

- **npm:** publishes `@mtlh/quartu` when `cli/` code changes — **minor bump by default**
  (`0.1.0` → `0.2.0` → …), with the bump committed back to `main`. Contract-breaking
  **major** cuts are manual: Actions → Release → Run workflow with `bump=major`, or set an
  unpublished version in `cli/package.json` + `CLI_VERSION` in `cli/src/config.ts` and merge
  (unpublished versions release as-is), or push a matching `cli-v<version>` tag.
- **Cloudflare:** applies D1 migrations (`--remote`), builds and deploys the web Worker when
  web inputs change, and deploys `quartu-cron` when `workers/cron/**` changes. Manual
  fallback: `npm run build && npx wrangler deploy` and
  `npx wrangler deploy -c workers/cron/wrangler.jsonc`.

Required repository secrets (the workflow fails loudly naming any missing):

- `NPM_TOKEN` — npm automation token with publish rights to the `@mtlh` scope
- `CLOUDFLARE_API_TOKEN` — account token with Workers Scripts Edit, Workers Assets Edit, and
  D1 Edit (Account resource)
- `CLOUDFLARE_ACCOUNT_ID` — Cloudflare account id

Keep the GitHub Action as the only automatic production deployer: if Workers Builds Git
integration auto-deploys on push too, disable it in the dashboard (Workers & Pages → quartu →
Settings → Builds) to avoid double deploys. Remember to set the GitHub OAuth secrets on the
web Worker itself.

## Performance benchmarks (pulse-audit)

This repo is gated by [`@mtlh/pulse-audit`](https://github.com/mtlh/pulse-audit):
`.pulse.json` budgets the public pages (`/` home + `/login`, mobile, 3 runs) and, via four
command actions (`scripts/cli-bench.mjs` suites), the full CLI surface — every command's
`--help` and startup (`cli-help`), offline success paths (`cli-offline`), per-command error
paths with asserted exit codes (`cli-errors`), and every `cli/dist` entry-chunk size
(`cli-size`). `.github/workflows/pulse-baseline.yml` records the `pulse-baseline` artifact
from `main`'s local production build (comparing against the previous main baseline for a
report-only benchmark delta); `.github/workflows/pulse-pr.yml` builds each PR the same way.
Both workflows generate `.pulse/ci.json` with `scripts/prepare-pulse-ci.mjs` so every
audited target, report URL and baseline key is the full local stack at
`http://127.0.0.1:4173`; CI never audits deployed production. Budgets are
ceilings several times the measured medians (web LCP ~990 ms / JS ~53 KiB client-nav runtime
with SSR first paint; CLI startup ~100 ms, `cli/dist` ~100 KiB at 0.2.0). Details, measured
tables and update flow: [docs/benchmarks.md](docs/benchmarks.md).

```sh
npm run bench:cli                    # CLI medians (builds cli/ first)
npm run lighthouse:audit             # every route (local demo preview) must median 100×4 in Lighthouse
npx pulse audit --base-url http://127.0.0.1:4173 --require-baseline  # PR gate locally
npx pulse audit                      # ad-hoc production smoke check (needs Chrome)
```

## Security

See [SECURITY.md](SECURITY.md). The short version:

- Machine tokens are hashed at rest and can only sync/report for their own machine (plus
  single-owner registry reads and HTTP-job management); job commands are never pushed and
  executed remotely.
- Local sync is metadata-only: job commands (only a SHA-256 fingerprint is uploaded), working
  directories and run output never leave your machine. `${QUARTU_*}` secret values are
  resolved locally at run time and never synced.
- HTTP-job header values and request bodies are stored in D1 — the cron Worker must send
  them — but are redacted on every API/UI/CLI read path (only a "set" indicator is shown),
  and jobs carrying either require https.
- The audit trail records actor/action/target/summary only — never header values, bodies,
  commands, run output or token material — and registry exports exclude header values,
  request bodies and token hashes.
