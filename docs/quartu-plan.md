# Quartu — Design & Build Plan

**Status:** Phases 0–5 implemented + verified end-to-end live (2026-12-15) — a good MVP. HTTP jobs beyond bare GET (migration `0005`): per-job method (GET/POST/PUT/PATCH/DELETE/HEAD), optional text request body (≤16 KiB, stored in D1, redacted on reads) and optional exact expected status — defaults preserve legacy GET/2xx-3xx semantics exactly. Governance & observability slice added (migration `0006`): secret-free audit trail, hourly run retention (`QUARTU_RUN_RETENTION_DAYS`, default 90), trailing-30-day run statistics with per-cron time-series graphs (duration/response-time per run + success rate per bucket, gap-filled hourly/daily series in `src/lib/run-series.ts`, SVG on job/overview pages, sparklines in CLI `show`/`status`), and versioned registry export/import (see §3/§8). Extended cron dialect implemented in both parsers (JAN–DEC/SUN–SAT names, `@yearly`…`@hourly` aliases, `?`, dom `L`/`<day>W`, dow `<weekday>L`/`<weekday>#<n>`; 6/7-field seconds/year forms remain explicitly rejected — see §8). Deployed: https://quartu.matthewtlharvey.workers.dev + `quartu-cron` Worker (every-minute Cron Trigger, shares D1) executing HTTP jobs; live proof: 191 local tasks synced to production, `quartu-cron:* * * * *` imported via `import-cloudflare`, and a `* * * * *` HTTP job created in the UI recorded `HTTP 200` runs from the cron Worker. Failure alerts: optional `QUARTU_ALERT_WEBHOOK_URL` secret (POSTed on failed runs, both executors). `install`/`uninstall` write `\Quartu\<id>` Task Scheduler entries calling `quartu run`. `@mtlh/quartu@0.1.0` published to npm 2026-12-15 (registry staging approval may be pending on npmjs.com); global CLI on the dev machine runs the same build. **Linux/macOS local support** (post-v1): the same commands work via the user crontab — Quartu-owned lines are tagged `# quartu:<segment>` (`nativeId` `quartu:<segment>`), only tagged lines are discovered/replaced/removed, `install` writes the normalised 5-field cron verbatim (aliases/names/`?` normalised; L/W/# specials refused — no Vixie equivalent) invoking `quartu run <id> --trigger scheduled`, and `run` executes via `/bin/sh` with process-group timeout kills. User crontab is the single POSIX backend (systemd user timers / launchd are non-goals, see §8); the backend sits behind injectable platform/runner seams unit-tested from the Windows dev host.
**Decisions locked:** registry-first execution · Windows + Linux/macOS local (user crontab on POSIX) · Cloudflare-only cloud (v1) · private single-user access.

> Implementation notes: SvelteKit 3 removed `event.platform` — bindings/secrets are read via
> `cloudflare:workers` `env` (`src/lib/server/platform.ts`). Cron-to-native mapping is hand-rolled
> in the CLI (no croner); `schtasks /v` rows are merged per TaskName (one row per trigger).
> Verified: local D1 + Worker preview, CLI `doctor` green, real sync of 191 unique tasks
> (258 schtasks rows merged), `/local` live, 401s on bad/no token.

## 1. What it is

A personal cron control plane. All local and cloud crons in one place instead of
spread across Task Scheduler, crontabs, Cloudflare Cron Triggers, and misc. web services.

Two deliverables, one system:

| Piece   | Form                                        | Role                                                                                                                            |
| ------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Web app | This repo (SvelteKit on Cloudflare Workers) | The registry/dashboard: see everything, edit definitions, view run history                                                      |
| CLI     | npm package `@mtlh/quartu` (bin: `quartu`)  | Setup-driven onboarding on each machine: discover native crons, sync them to the registry, (phase 3) install + run jobs locally |

Quartu is a **registry first, executor second**. The web app never reaches into a
machine and runs a command (see §6 Security).

## 2. Reference: `pulse-audit` patterns adopted

Modelled on `@mtlh/pulse-audit` (same author's CLI), specifically:

- Scoped ESM package; `bin` entry `dist/cli.js`; built with `tsup`; dev via `tsx src/cli.ts`;
  `prepublishOnly` build; `files: ["dist", "README.md", "LICENSE"]`.
- Commander for the CLI surface; Zod for config validation; Vitest for tests.
- **One config file** drives everything (Pulse: `.pulse.json` → Quartu: `.quartu.json`),
  with `-c/--config`, `--out`, `--force` on `init`.
- `init` with a `--from` source flag; `doctor` = one-screen environment verdict.
- `--json`: stdout carries _only_ machine-readable output; progress/warnings → stderr.
  `--quiet` suppresses tables but keeps errors.
- **Exit codes:** `0` ok · `1` a run/check failed · `2` config/tool error.
- `${ENV_VAR}` expansion in config, **allowlist-only** (Pulse: `PULSE_*`) so a
  repo-supplied config cannot read unrelated secrets. Quartu: `QUARTU_*` only.
  Secret _values_ are never synced to the server — only `${QUARTU_X}` references.
- `prune`-style command for entries that no longer exist at the source.
- Lazy command loading so `--version`/`--help`/`doctor` stay fast.

## 3. Architecture

```
┌─ Web (SvelteKit, Cloudflare Workers) ────────────────────────────────┐
│  /            Overview: counts, failures, next runs, machines         │
│  /local       Jobs on your machines (target=local)                    │
│  /cloud       Cloudflare crons + HTTP jobs (target=cloud|http)        │
│  /jobs/[id]   Detail: schedule, next 5 runs, run history, last output │
│  /runs        Cross-source run history                                │
│  /settings    Machines + API tokens (single owner)                    │
│  /api/v1/*    heartbeat · sync · runs · jobs (machine-token auth)     │
└──────▲──────────────────────────────▲───────────────▲────────────────┘
       │ sync (snapshot + run reports)│ pull (approved│ Cloudflare Cron
       │                              │ jobs, phase 3)│ Trigger (phase 4)
┌──────┴──────────────────────────────┴───────────────┴────────────────┐
│  CLI @mtlh/quartu (Windows / Linux / macOS machine)                   │
│  init · doctor · scan · sync · list · add · run · install · logs      │
│  Config: %USERPROFILE%\.quartu\config.json / ~/.quartu/config.json    │
│          <.quartu.json> in a project (project jobs, optional)         │
│  State:  last-sync snapshot (drift detection, like Pulse baselines)   │
└───────────────────────────────────────────────────────────────────────┘
```

Storage: **Cloudflare D1** (single-user scale; SQLite is plenty). Binding
`DB` added to `wrangler.jsonc` in Phase 0. No KV needed initially.

### Data model (D1)

```sql
machines  (id, name, os, cli_version, last_seen_at, created_at)
api_tokens(id, machine_id NULL, label, token_hash, created_at, last_used_at)  -- machine tokens + owner session token
jobs      (id, name, target,            -- local | cloud | http
           machine_id NULL, source,     -- imported | manual | cloudflare | quartu
           cron_expr, timezone, command, url, cwd,
           timeout_ms, overlap_policy,  -- skip | queue (phase 3+)
           enabled, tags,               -- JSON strings where noted
           last_run_at, next_run_at, last_status,  -- ok | failed | running | unknown
           created_at, updated_at)
runs      (id, job_id, started_at, finished_at, exit_code, trigger,  -- scheduled | manual | sync-import
           stdout_truncated, stderr_truncated, created_at)
audit_events (id, actor_kind,               -- machine | session | system (+ actor_ref)
              actor_ref, action, target_type, target_id, summary, created_at)  -- migration 0006
```

**Governance & observability (implemented):** audit events are written for token
creation, HTTP job create/upsert/patch/delete, enable/disable toggles, job
deletion, and one aggregate row per sync/cloud-sync that changed anything
(never per-job-per-sync, and nothing for a no-change sync). Summaries are
secret-free by construction (field names and counts, never header values,
bodies, commands, output or token material) and recording is best-effort so an
audit failure cannot break the mutation. Primary read surface: the Settings
**Audit trail** section; `GET /api/v1/audit` (machine-token) is its API twin.
Run retention runs hourly in the `quartu-cron` Worker (`QUARTU_RUN_RETENTION_DAYS`,
default 90, `0` disables; invalid → default), deleting in bounded batches of
500 and **never a job's latest run**, preserving last-status context. Stats are
trailing-30-day aggregates (run count, success rate over exited runs, avg/max
duration from `finished_at − started_at`) on the overview, job page and run
history, via `GET /api/v1/stats`; demo mode computes the same shapes from demo
runs. The same aggregates as a gap-filled time series (`getRunSeries`, hourly
≤7d / daily ≤90d buckets, `?bucket=` on the stats/job APIs) feed hand-rolled
SVG graphs — per-run duration/response-time and per-bucket success rate with a
data-table fallback — on the job page and overview, and sparkline trends in
CLI `show`/`status`. Registry export (`GET /api/v1/export`, Settings download, `quartu export`)
is versioned JSON with header values reduced to names, local commands
fingerprint-only and no token hashes; `quartu import` recreates HTTP jobs
(upsert by name) and reports local/cloud rows as skipped, since they cannot be
recreated server-side by design.

Identity: a job is uniquely keyed by `(source, machine_id, native_id)` where
`native_id` is the Task Scheduler task path `\Quartu\<segment>` (Windows
local), the crontab marker identity `quartu:<segment>` (Linux/macOS local),
or Worker name + trigger
index (cloud). Re-imports upsert; nothing is duplicated.

## 4. Web app (reusing the starter)

Keep from the starter: Svelte 5 runes style, `app.css` brand tokens
(`--brand #c93400`, light/dark schemes), `hooks.server.ts` security headers,
adapter-cloudflare build. Replace the counter home page and `/api/hello`.

- **`/local`** and **`/cloud`** are the two headline sections — same jobs table,
  filtered by `target`, different capabilities (local: "machine offline since…";
  cloud: "executed by Quartu/Cloudflare").
- **`/jobs/[id]`**: human cron translation ("every day at 03:00, Europe/London"),
  next-5-runs preview, run history with output.
- Cron parsing/next-run: evaluate `croner` (small, TS-native, timezone-aware)
  in Phase 1; decision recorded here before use.
- **Auth (single-user):** GitHub OAuth (allow-listed usernames) with opaque,
  SHA-256-hashed, revocable D1 sessions — no passwords stored, no signup in v1.
  Machine tokens are separate, hashed at rest, revocable per machine.
  (An env owner-token login existed briefly and was removed.)

## 5. CLI specification (v1)

```bash
npx @mtlh/quartu init [--from task-scheduler]   # wizard: machine name, server URL, token, scan offer (--from crontab on Linux/macOS)
quartu doctor                                    # Node, config, schtasks/crontab access, token valid, server reachable, last sync
quartu scan [--dry-run]                          # discover opt-in native-scheduler Quartu entries → preview table
quartu sync [--dry-run] [--json]                 # push snapshot + pending run reports; diff vs last snapshot
quartu list [--local|--cloud|--http] [--offline] [--json]  # server registry (web views), offline fallback
quartu status · machines · show <id> · runs [--job <id>]   # web overview / machines / job page / runs
quartu add <id> --cron "<expr>" --cmd "<cmd>" [--install] [--sync]  # local job in .quartu.json
quartu add-http <name> --url <url> --cron "<expr>" [--timezone <tz>] [--method GET|POST|PUT|PATCH|DELETE|HEAD] [--body <text>] [--expect-status <code>]  # web /cloud form twin (POST /api/v1/http/jobs)
quartu run <id>                                  # phase 3: execute locally, capture, report
quartu install <id> | uninstall <id>             # phase 3: native entry → `quartu run <id>`
quartu enable|disable <id> · delete <id> · prune
```

> **CLI ↔ web parity (implemented):** the CLI and the web are two access points to one
> registry. Registry reads/management (`GET/PATCH/DELETE /api/v1/jobs[/:id]`, `GET /api/v1/runs`,
> `GET /api/v1/machines`, `POST /api/v1/http/jobs`) use the machine token, and HTTP-job
> validation is shared with the web form (`validateHttpJob` in `src/lib/http-job.ts`,
> re-exported from `src/lib/server/db.ts`).
> The local-sync endpoint still force-maps everything it accepts to `target=local`.

**Windows scan (v1 source):** `schtasks /query /fo CSV /v` → parse TaskName,
Schedule Type, Next/Last Run Time, Last Result, Task To Run, Status.
Known limits, documented not hidden: trigger→cron translation is best-effort
(daily/weekly/monthly map cleanly; "on logon"/event triggers import as
`schedule: non-cron` with the native trigger preserved verbatim); disabled
tasks import as `enabled=false`.

**POSIX scan/install (Linux/macOS):** the user crontab (`crontab -l` /
`crontab -`) is the one backend for both OSes. Only lines ending with the
marker `# quartu:<segment>` are Quartu-owned (a leading `#` means disabled);
`native_id` is `quartu:<segment>`. The marker is the POSIX equivalent of the
`\Quartu\` namespace: scan discovers only tagged lines, `install` creates/
replaces only the target tagged line (normalised cron verbatim — aliases/
names/`?` normalised, L/W/# specials and 6-field expressions refuse with
exit 2), and `uninstall` removes only exact-segment tagged lines, so foreign
crontab lines can never be touched (covered by unit tests). Sync stays
metadata-only (SHA-256 fingerprint); `run` executes via `/bin/sh -c` with
detached process-group timeout kills (SIGTERM → SIGKILL).

**Config precedence:** `-c` flag > project `.quartu.json` > user config (`%USERPROFILE%\.quartu\config.json` on Windows, `~/.quartu/config.json` — or `$XDG_CONFIG_HOME/quartu/config.json` — elsewhere).
Machine identity + token live only in the user config, never in a repo file.

## 6. Execution model & security rules

1. **Phases 1–2 registry-only.** CLI discovers and reports; web views/edits
   definitions. No remote execution path exists.
2. **Phase 3 local install.** `quartu install` writes a native entry invoking
   `quartu run <id> --trigger scheduled` (Task Scheduler `\Quartu\<id>` on
   Windows; a user-crontab line tagged `# quartu:<id>` on Linux/macOS).
   Execution is local, survives Quartu
   downtime, and the machine only ever runs jobs that were installed/approved
   on that machine. Web "run now" = a queued request picked up on next sync,
   shown as _"queued — machine offline"_ when unreachable. Never pretend otherwise.
3. **Phase 4 cloud.** A Cron Trigger in this Worker (1-min granularity) fires
   due `http` jobs; Cloudflare-native crons are imported from wrangler config/API.
   Workers cannot run arbitrary shell or containers — there is no shell to spawn
   and no local filesystem/process model to execute in — so cloud jobs are
   HTTP-only, by design. Within that constraint a job fires with its configured
   method (GET/POST/PUT/PATCH/DELETE/HEAD, default GET), optional text body
   (sent as-is; `Content-Type` via headers) and optional exact expected status
   (default: the legacy 2xx/3xx rule, plus optional body-prefix check). Bodies
   are stored in D1 only because the Worker must send them, require
   `https://`, and are redacted on every read path like header values.
4. **Token = sensitive.** A leaked machine token must not equal RCE: tokens
   authorize _reporting and definition sync for that machine only_. Commands
   are never pushed-and-executed without a prior local install/approval.
   Job commands may contain `${QUARTU_*}` refs resolved locally at run time;
   values never leave the machine.
5. Run output stored truncated (first/last ~8 KB), secrets redaction is the
   user's job via env refs — stated plainly in docs.

## 7. Build plan

| Phase | Deliverable                                                                                                       | Acceptance test                                                                                                   |
| ----- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| 0     | D1 binding + schema/migrations; owner auth; `/api/v1` skeleton; dashboard shell at `/` with `/local` `/cloud` nav | Empty dashboard serves locally via `wrangler dev`; unauthenticated API → 401                                      |
| 1     | `cli/` package (tsup/Commander/Zod): `init`, `doctor`, `list` from local config; croner decision                  | `npx quartu doctor` green on the Windows dev box; `--json` stdout parses cleanly                                  |
| 2     | `scan` imports Task Scheduler; `sync` pushes snapshot + heartbeat; `/local` lists real jobs; `prune`              | Your actual local tasks appear on the site, correctly enabled/disabled                                            |
| 3     | `install`/`run`/`uninstall`, run reporting, `logs`, overlap + timeout handling                                    | Add test job → installs → runs on schedule → exit/output visible on web; failing command shows failed with stderr |
| 4     | `/cloud`: Cloudflare cron import (wrangler config/API); HTTP jobs via Worker Cron Trigger                         | A `* * * * *` HTTP job fires, logs a run; imported Worker crons list their triggers                               |
| 5     | Polish: drift diff in `sync --dry-run`, failure alerts (webhook), next-run previews everywhere                    | Break a job's command → failure surfaces on overview + alert fires                                                |

Repo shape: web stays at repo root; CLI in `cli/` as its own publishable
package sharing only the HTTP API contract. Release flow mirrors Pulse
(version bump on `main` → build → publish `@mtlh/quartu`).

## 8. Risks & non-goals

- **Non-goals v1:** public signup/multi-tenancy; systemd user timers and
  launchd as separate backends (the user crontab covers Linux + macOS with one
  coherent backend); executing arbitrary shell or
  containers in the cloud — a permanent non-goal by platform design (Workers
  have no shell/process execution; faking a "cloud shell" target would break
  the registry-first security model), HTTP methods/bodies/statuses are the
  executable cloud surface; replacing OS schedulers (Quartu wraps them, doesn't fight them);
  Prometheus/OpenTelemetry metrics exporters — the JSON stats/audit APIs
  (`GET /api/v1/stats`, `GET /api/v1/audit`) are the documented observability
  interface at personal-tool scale, deliberately not half-built exporters.
- **Cron dialect (implemented):** 5 fields (`minute hour dom month dow`) with
  `*`/steps/values/ranges/lists; JAN–DEC and SUN–SAT names anywhere a number
  is allowed in month/dow (case-insensitive, mixed name/number ranges ok);
  aliases `@yearly`/`@annually`, `@monthly`, `@weekly`, `@daily`/`@midnight`,
  `@hourly`; `?` as whole-field wildcard in dom/dow (unrestricted, like `*`);
  dom `L` (last day) and `<day>W` (nearest weekday within the month) and dow
  `<weekday>L` (last such weekday) / `<weekday>#<n>` (n-th, 1–5) — specials
  are whole-field only and count as restricted for the dom/dow OR rule. The
  parser and matcher/nextRuns (incl. timezone/DST) are hand-rolled in
  `src/lib/cron.ts` and mirrored in `cli/src/cron.ts` (validation +
  normalisation for `install`); validation errors name the specific problem.
- **Non-goal (cron):** 6/7-field seconds/year schedules, `L-<n>` offsets,
  `LW`, week fields, `@reboot`. Seconds/year are rejected explicitly because
  execution granularity is 1 minute (cron Worker trigger, native
  schedulers) — a per-second schedule could not be honoured honestly.
  (Native `install` normalises aliases/names/`?` before mapping; L/W/#
  specials have no schtasks or Vixie-cron equivalent and refuse there.)
- **Risks:** Task Scheduler trigger variety (mitigated by verbatim preservation);
  Cloudflare Cron 1-minute granularity + Worker limits (HTTP jobs only);
  output truncation hiding failures (exit code is the source of truth);
  scope creep toward a general job platform (phases are the fence).

## 9. Score

**7.5/10** — personal usefulness 9 · originality 6 · MVP buildability 8 ·
full-vision complexity 4 · public-product readiness 5. Strong as personal OSS
tooling under the registry-first discipline above; the score only holds if
phases stay boring and sequential.
