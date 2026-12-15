# Quartu

A personal cron control plane: every local and cloud cron in one place instead of
spread across Task Scheduler, crontabs, Cloudflare Cron Triggers and misc. services.

Two pieces, one system:

| Piece   | Where                                            | Role                                                                |
| ------- | ------------------------------------------------ | ------------------------------------------------------------------- |
| Web app | this repo (SvelteKit on Cloudflare Workers + D1) | Registry/dashboard: `/local`, `/cloud`, run history                 |
| CLI     | [`cli/`](cli/README.md) — `@mtlh/quartu` on npm  | Setup-driven per machine: discover native crons, sync, run + report |

Quartu is **registry-first**: the web app never executes commands on your machines.
A machine token authorises sync/run-reporting for that machine, registry reads, and HTTP-job
management (single-owner instance) — never remote execution of local commands.
See [docs/quartu-plan.md](docs/quartu-plan.md) for the full design, security rules and roadmap.

## Status

- ✅ Phases 0–4: D1 schema + token auth + `/api/v1` sync API, dashboard (overview / local / cloud / runs / settings), CLI `init`/`doctor`/`scan`/`sync`/`list`/`run`/`install`/`uninstall`/`import-cloudflare`/`prune`, HTTP jobs executed by the `quartu-cron` Worker every minute, optional failure webhook (`QUARTU_ALERT_WEBHOOK_URL` secret)
- ✅ CLI ↔ web parity: the CLI is a second access point to the same registry — server-backed `list`/`show`/`status`/`machines`/`runs`, `add` (local `.quartu.json` job, optional `--install`/`--sync`), `add-http` (web `/cloud` form twin via `POST /api/v1/http/jobs`), `enable`/`disable` (web toggle), `delete`; read/manage endpoints under `/api/v1/jobs|runs|machines` share one validation code path with the web (`validateHttpJob` in `src/lib/server/db.ts`)
- ✅ Deployed: https://quartu.matthewtlharvey.workers.dev + `quartu-cron` Worker (remote D1 created + migrated, owner secret set). Local discovery is **opt-in**: only `\Quartu\…` Task Scheduler tasks (created manually there or via `quartu install`) plus `.quartu.json` project jobs are synced — the registry starts empty.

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

Web app: build command `npm run build`, deploy `npx wrangler deploy` (or Cloudflare's
Git integration / Workers Builds). Cron Worker (HTTP job executor, separate deploy):

```sh
npx wrangler deploy -c workers/cron/wrangler.jsonc
```

Remember to apply D1 migrations and set the GitHub OAuth secrets on the web
Worker. CLI publishing: `npm login` once and `npm publish` in `cli/`, or set an
`NPM_TOKEN` repo secret and push a `cli-v<version>` tag (`.github/workflows/release-cli.yml`).

## Security

See [SECURITY.md](SECURITY.md). Key rules: tokens are hashed at rest; a machine
token can only sync/report for its own machine (plus single-owner registry reads and HTTP-job
management); local sync is metadata-only —
job commands (only a SHA-256 fingerprint is uploaded) and run output never
leave your machine, so the registry knows names/schedules/status but not what
your jobs actually run; job commands are never pushed and executed remotely;
`${QUARTU_*}` secret values are resolved locally at run time and never synced.
