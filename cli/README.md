# @mtlh/quartu

Quartu CLI — the second access point to the same registry the web app shows: set up local jobs
(Windows Task Scheduler, or the user crontab on Linux/macOS) and HTTP (web) cron jobs, sync them, and browse/edit jobs, runs and
machines from the terminal. Registry-first: the CLI discovers and reports; it never executes
server-pushed commands (HTTP jobs are fired by the `quartu-cron` Worker, local jobs on the machine).

## Quick start

```bash
npx @mtlh/quartu init --server https://quartu.example.com --token <machine-token> --name my-pc --from task-scheduler   # Windows; --from crontab on Linux/macOS
npx @mtlh/quartu doctor
npx @mtlh/quartu scan
npx @mtlh/quartu sync
npx @mtlh/quartu list
npx @mtlh/quartu status
npx @mtlh/quartu add-http health-ping --url https://example.com/healthz --cron "*/15 * * * *"
npx @mtlh/quartu add nightly-backup --name "Nightly backup" --cron "0 3 * * *" --cmd backup.cmd --install --sync
```

Or install globally: `npm i -g @mtlh/quartu`, then use `quartu`.

Machine identity + token live in `%USERPROFILE%\.quartu\config.json` on Windows
(`~/.quartu/config.json` elsewhere; `$XDG_CONFIG_HOME/quartu/config.json` if set).
Sync state (last snapshot) lives next to it as `state.json`. A project may also carry an
optional `.quartu.json`:

```json
{
	"jobs": [
		{
			"id": "nightly-backup",
			"name": "Nightly backup",
			"cron": "0 3 * * *",
			"cmd": "backup.cmd",
			"cwd": "C:\\jobs",
			"env": { "MODE": "prod" },
			"jitterSeconds": 60
		}
	]
}
```

Config precedence for `-c/--config`: explicit file > project `.quartu.json` (walked up from
the cwd) > user machine config. Machine identity/token are only read from the user config
(unless `-c` points directly at a machine config file).

`${QUARTU_*}` references (allowlist: `QUARTU_` prefix only) in config values, and in a
project job's `cwd`/`env` values at run time, are expanded locally. Secret values never
leave the machine — only the references are synced.

## Commands

| Command                                                                                                                                                                                                                                                                                                             | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quartu init [--server <url> --token <t> --name <n>] [--from task-scheduler\|crontab] [--force] [--out <path>]`                                                                                                                                                                                                     | Write machine config, print a doctor summary; `--from task-scheduler` (Windows) or `--from crontab` (Linux/macOS) also scans. Interactive prompts only on a TTY when flags are missing; non-TTY requires the flags.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `quartu doctor`                                                                                                                                                                                                                                                                                                     | One-screen verdict: Node version, config validity, native-scheduler reachability (`schtasks` on Windows, `crontab` on Linux/macOS — "no crontab yet" counts as reachable), server reachable with token (`GET /api/v1/me`), last sync.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `quartu scan [--dry-run]`                                                                                                                                                                                                                                                                                           | List **opt-in** native-scheduler entries (read-only): on Windows only tasks under the `\Quartu\` folder; on Linux/macOS only user-crontab lines ending with the marker `# quartu:<segment>` — create one manually there or via `install`; everything else on the machine is ignored. Windows trigger→cron mapping is best-effort (daily/weekly/monthly map; other triggers import as non-cron with the native schedule preserved verbatim). On POSIX the 5-field schedule is native cron, so it is kept verbatim whenever it is valid Quartu cron (extended dialect incl. names); `@reboot`/unknown macros import as non-cron with the schedule preserved verbatim. A commented-out managed crontab line imports as disabled. |
| `quartu sync [--dry-run]`                                                                                                                                                                                                                                                                                           | Heartbeat, then push the snapshot via `POST /api/v1/sync`: opt-in native entries (`\Quartu\` tasks / `quartu:<segment>` crontab lines) plus jobs defined in a project `.quartu.json` (unless an installed wrapper already covers them). **Metadata-only**: name, schedule, enabled, timezone, next/last status — never the command itself (only its SHA-256 fingerprint, so the registry can show "changed" without seeing paths/args/secrets) and never `cwd`. `--dry-run` shows added/changed/removed vs the last snapshot without calling the server. Saves local state on success (plaintext commands stay in local `state.json` only, so `run` still works offline).                                                     |
| `quartu import-cloudflare [paths...] [--dry-run]`                                                                                                                                                                                                                                                                   | Scan paths (default cwd, recursively) for `wrangler.toml`/`wrangler.json`/`wrangler.jsonc` and sync their Cron Triggers via `POST /api/v1/cloud/sync`. `--dry-run` lists jobs without calling the server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `quartu list [--local\|--cloud\|--http] [--offline]`                                                                                                                                                                                                                                                                | Registry jobs from the server (web `/local` + `/cloud` views; `--cloud` = cloud + HTTP). Falls back to the local view (project jobs + last sync snapshot) when no config / server unreachable (except `--cloud`/`--http`); `--offline` forces the local view. Works offline.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `quartu status [--offline]`                                                                                                                                                                                                                                                                                         | Web-overview twin: local/cloud counts, failing jobs, coming up, machines online, trailing-30-day run statistics (count, success rate, avg duration) and daily duration/success sparkline trends when the server provides them. `--offline` summarises local jobs only.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `quartu machines`                                                                                                                                                                                                                                                                                                   | Registered machines with online/last-seen state (web overview).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `quartu show <id>`                                                                                                                                                                                                                                                                                                  | One job like the web job page: schedule + timezone, command (fingerprint for local) or URL, next-run preview, recent run history, trailing-30-day run statistics, and daily duration/success sparkline trends when available (the web job page graphs the same series). Resolves by server id, nativeId, or name; offline fallback shows the local definition.                                                                                                                                                                                                                                                                                                                                                                |
| `quartu runs [--job <ref>] [--limit <n>]`                                                                                                                                                                                                                                                                           | Recent run history from the registry (web `/runs`), newest first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `quartu add <id> --cron "<expr>" --cmd "<cmd>" [--name <label>] [--cwd <path>] [--env K=V...] [--jitter <seconds>] [--install] [--sync] [--force] [--out <path>]`                                                                                                                                                   | Add/replace a **local** job in `.quartu.json` (walked up from cwd, else `./.quartu.json`) — no hand-editing JSON. `--jitter` sets the per-job random delay (whole seconds 0–300) applied by `quartu run --trigger scheduled`; `--install` also creates the native Quartu entry (`\Quartu\<id>` task on Windows; a `# quartu:<segment>` crontab line on Linux/macOS); `--sync` also pushes to the registry. Duplicate ids need `--force`.                                                                                                                                                                                                                                                                                      |
| `quartu add-http <name> --url <url> --cron "<expr>" [--timezone <tz>] [--jitter <seconds>] [--method <GET\|POST\|PUT\|PATCH\|DELETE\|HEAD>] [--body <text>\|--data <text>] [--expect-status <code>] [--header "Name: value"...] [--timeout <seconds>] [--expect-body-prefix <text>] [--if-not-exists] [--disabled]` | Create/**upsert-by-name** an **HTTP (web) cron job** in the registry — the CLI twin of the web `/cloud` form, same validation. Re-running updates the same job (id stable) instead of duplicating, unless `--if-not-exists` leaves it untouched. `--jitter` sets a deterministic per-occurrence random delay (whole seconds 0–300) applied by the `quartu-cron` Worker. Alias: `create-http`. See [HTTP cron jobs](#http-web-cron-jobs).                                                                                                                                                                                                                                                                                      |
| `quartu enable <id>` / `quartu disable <id>`                                                                                                                                                                                                                                                                        | Toggle a registry job (web job-page toggle). For local jobs this is the registry flag only — the native entry is changed by `install`/`uninstall`, exactly like the web.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `quartu delete <id> [--uninstall] [--force] [--dry-run]` (alias `rm`)                                                                                                                                                                                                                                               | Delete a job: local project jobs are removed from `.quartu.json` (`--uninstall` also deletes the Quartu-managed native entry; next `sync` prunes the row); HTTP/manual registry jobs are deleted server-side. Imported local rows need `--force` (they would otherwise reappear on sync).                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `quartu export [--out <path>]`                                                                                                                                                                                                                                                                                      | Download the versioned registry export (`GET /api/v1/export`) to a file, or stdout. Header **values**, request bodies, local commands and token hashes are never included (header names + command fingerprints only).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `quartu import <path> [--dry-run]`                                                                                                                                                                                                                                                                                  | Import an export file: HTTP jobs are recreated via the upsert-by-name API (header values must be re-supplied — they are never exported); local and cloud rows are reported **skipped** with reasons, since they cannot be recreated server-side by design. `--dry-run` prints the plan without calling the server.                                                                                                                                                                                                                                                                                                                                                                                                            |
| `quartu run <id> [--timeout <ms>] [--trigger manual\|scheduled]`                                                                                                                                                                                                                                                    | Execute a job (by nativeId or project id) locally, capture stdout/stderr (capture capped at ~256KB/stream in memory) and show it **locally only**; report just exit code + timing via `POST /api/v1/runs` — output is never uploaded or stored server-side. Default timeout 10 minutes; on timeout the whole process tree is killed (cmd tree on Windows, `/bin/sh` process group — SIGTERM then SIGKILL — on Linux/macOS). `install` passes `--trigger scheduled`.                                                                                                                                                                                                                                                           |
| `quartu install <id> [--cron <expr>] [--name <label>] [--dry-run]`                                                                                                                                                                                                                                                  | Create/replace the native Quartu entry that invokes `quartu run <id>` on the job's (or overridden) schedule, so it executes unattended: a `\Quartu\<id>` Task Scheduler entry (`schtasks /create /f`) on Windows, or a user-crontab line tagged `# quartu:<segment>` on Linux/macOS. Re-installing overwrites only that Quartu entry.                                                                                                                                                                                                                                                                                                                                                                                         |
| `quartu uninstall <id> [--dry-run]`                                                                                                                                                                                                                                                                                 | Delete only the Quartu-managed entry created by `install` (`\Quartu\<id>` on Windows; the crontab line whose trailing marker is exactly `# quartu:<segment>` on Linux/macOS). It **never** touches foreign entries (e.g. `\Microsoft\...` tasks or untagged crontab lines) — sanitization/marker matching cannot escape the namespace.                                                                                                                                                                                                                                                                                                                                                                                        |
| `quartu prune [--dry-run]`                                                                                                                                                                                                                                                                                          | Remove stale entries — snapshot jobs no longer present in the native scheduler — from the local snapshot only. (Server-side prune happens via the next `sync` diff.)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

## Cron expressions

Both the web app/Worker (`src/lib/cron.ts`) and this CLI (`cli/src/cron.ts`) accept the same
extended 5-field dialect — `minute hour day-of-month month day-of-week` — validated identically
on `add`/`add-http`, the web `/cloud` form and `POST /api/v1/http/jobs`, with an error that says
_why_ an expression was rejected:

| Feature               | Forms                                                                                                                                               | Notes                                                                                                                                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Base                  | `*`, `*/5`, `9`, `9/15` (= 9..max/step), `1-5`, `1-10/2`, `1,15`                                                                                    | Lists, ranges and steps as usual                                                                                                                                                                                                                      |
| Names                 | `JAN`–`DEC` (month), `SUN`–`SAT` (day-of-week)                                                                                                      | Three letters, case-insensitive, anywhere a number is allowed (values, ranges, lists, steps; name/number ranges may mix, e.g. `1-FRI`). Day-of-week 0 and 7 are both Sunday. Full names (`JANUARY`, `MONDAY`) are rejected                            |
| Aliases               | `@yearly`/`@annually` → `0 0 1 1 *`, `@monthly` → `0 0 1 * *`, `@weekly` → `0 0 * * 0`, `@daily`/`@midnight` → `0 0 * * *`, `@hourly` → `0 * * * *` | Whole expression only; `@reboot` and unknown aliases are rejected                                                                                                                                                                                     |
| `?`                   | `0 9 ? * MON`, `0 9 15 * ?`                                                                                                                         | Whole day-of-month/day-of-week field only; means unrestricted (like `*`)                                                                                                                                                                              |
| `L` (dom)             | `0 9 L * *`                                                                                                                                         | Last day of the month; whole field only                                                                                                                                                                                                               |
| `<day>W` (dom)        | `0 9 15W * *`, `0 9 1W * *`                                                                                                                         | Nearest weekday (Mon–Fri) to that day within the month: Saturday → Friday before (Mon 3rd for the 1st), Sunday → Monday after (Friday before at month-end); a day past month-end (e.g. `31W` in April) clamps to the last day first. Whole field only |
| `<weekday>L` (dow)    | `0 9 * * 5L`, `0 9 * * FRIL`                                                                                                                        | Last such weekday of the month; whole field only (bare `L` in day-of-week is rejected — use e.g. `6L`)                                                                                                                                                |
| `<weekday>#<n>` (dow) | `0 9 * * 5#3`, `0 9 * * FRI#3`                                                                                                                      | n-th such weekday of the month, n = 1–5; months without an n-th occurrence are skipped. Whole field only                                                                                                                                              |

Day-of-month/day-of-week keep standard Vixie **OR semantics** when both are restricted; `*`
and `?` are unrestricted and every other form (including the L/W/# specials) is restricted — so
`0 9 L * 5` fires on the last day of the month _or_ on Fridays, while `0 9 ? * 5#3` fires only on
the third Friday.

**Explicitly not supported** (rejected with a specific error, never silently reinterpreted):
6/7-field expressions with seconds and/or a year field — execution granularity is 1 minute
everywhere (cron Worker trigger, native schedulers), so second-level schedules cannot be
honoured honestly; `L-<n>` offsets and `LW`; combining L/W/#/`?` into lists, ranges or steps;
names in the minute/hour/day-of-month fields.

## Install schedules (cron subset)

`install` resolves the job from project `.quartu.json` first, then the last-sync snapshot;
`--cron` overrides its expression. The expression is normalised first (aliases expanded,
JAN–DEC/SUN–SAT names → numbers, `?` → `*`), so `@weekly`, `MON` and `?` forms install or
refuse exactly like their numeric equivalents (`MON-FRI` refuses exactly like `1-5` on Windows;
L/W/# specials refuse on both backends — they have no equivalent in either native subset).

**Linux/macOS (`crontab`):** the user crontab speaks 5-field cron natively, so after normalisation
there is no further translation subset — the normalised expression is installed verbatim as
`<cron> <node cli.js -c <config> run <id> --trigger scheduled> # quartu:<segment>`.
L/W/# specials (no Vixie-cron equivalent), `@reboot`, 6-field expressions, and out-of-range values
are refused with exit 2. Cron runs with a minimal environment, so the line invokes node + the built
`cli.js` by absolute path (conceptually `quartu run <id> --trigger scheduled`) rather than relying
on `PATH`. To create an entry by hand instead, append ` # quartu:<segment>` to your own cron line
and run `quartu sync`; comment the line out (`# …`) to disable it. Rewriting the crontab preserves
every untagged line verbatim.

**Windows (`schtasks`):** only this 5-field subset maps to `schtasks`:

| Cron                                                        | schtasks                            |
| ----------------------------------------------------------- | ----------------------------------- |
| `* * * * *`                                                 | `/sc MINUTE /mo 1 /st 00:00`        |
| `*/N * * * *` (N divides 60; 1–59)                          | `/sc MINUTE /mo N /st 00:00`        |
| `M H * * *`                                                 | `/sc DAILY /st HH:MM`               |
| `M H * * DOW` (numeric 0–7, comma list; 0 and 7 are Sunday) | `/sc WEEKLY /d MON,TUE,… /st HH:MM` |
| `M H D * *` (numeric day-of-month list)                     | `/sc MONTHLY /d D,… /st HH:MM`      |

The explicit `/st 00:00` anchors `schtasks`' MINUTE repetition to clock boundaries
(`:00`, `:05`, …) instead of task-creation time, so a `*/30` cron fires at `:00` and `:30`
rather than e.g. `:25`/`:55`. Steps that do not divide an hour are refused because Windows
would repeat continuously across the hour boundary, which is not the same cron schedule.

Anything else — ranges, steps in hour/dom/dow, a restricted month field, dom **and** dow both
restricted, or L/W/# specials — is refused with exit 2. Create such a task natively if needed,
then run `quartu sync` to import it. Scanning maps Windows `One Time Only, Minute` repeating
tasks back to the equivalent cron (`Repeat: Every` plus start minute), including legacy
unaligned tasks (`25,55 * * * *`). Re-run `quartu install <id>` after upgrading to realign an
older minutely task. `--dry-run` prints the exact `schtasks` command (or, on
Linux/macOS, the exact crontab line) without running it. Windows tasks run hidden: `install`
writes a per-job VBS launcher under `%USERPROFILE%\.quartu\tasks\` (UTF-16LE) and points the task
at `wscript.exe //B //Nologo "<launcher>"`; the launcher runs `quartu run` with window style 0,
waits for completion and propagates the exit code. `quartu run` also spawns job commands and
`schtasks`/`taskkill` helpers with `windowsHide`, so no console window pops up on the desktop.
Re-run `install` for existing tasks to switch them to the hidden launcher (and to realign older
minutely tasks to `/st 00:00`). `--name <label>` overrides the entry segment (`\Quartu\<label>` /
`# quartu:<label>`; default: the job id, sanitized, with a warning on stderr if sanitization
changed it); uninstall by that segment.

## Jitter

Set per-job `jitterSeconds` (whole seconds, 0–300; `jitter` is accepted as an alias in
`.quartu.json`) to delay scheduled runs by a random offset in `[0, jitterSeconds]`:

- **Local jobs:** `quartu add --jitter 60` (or edit `.quartu.json`). `quartu run --trigger
scheduled` sleeps for the random offset before starting; manual `quartu run` never waits.
  The value syncs with the job and is shown in `show` and the web UI.
- **HTTP/cloud jobs:** the `/cloud` form's Jitter field, `quartu add-http --jitter 30`, or
  `jitterSeconds` on `POST /api/v1/http/jobs` and `PATCH /api/v1/jobs/:id`. The cron Worker
  derives a stable per-occurrence offset from the job id and nominal fire minute, so every
  occurrence fires exactly once in the minute that owns its delayed instant (with a sub-minute
  wait when needed). Imported Cloudflare crons are executed by Cloudflare, not Quartu, so
  Quartu cannot add jitter to them.

## HTTP (web) cron jobs

`quartu add-http` registers a job the `quartu-cron` Worker fires on schedule. By default it is a plain GET with no body and 2xx/3xx = success (unless a body prefix is set) — exactly as before. It is an **upsert by name**: scripted setup sequences can re-run safely — the same-named manual HTTP job is updated in place; `--if-not-exists` returns the existing job untouched instead. `--disabled` creates it disabled so you can verify, then `quartu enable <name>`.

- **Method & body:** `--method <GET|POST|PUT|PATCH|DELETE|HEAD>` (default GET) plus `--body <text>` (alias `--data`) for a request body sent as-is, max 16 KiB; GET/HEAD cannot carry a body. Set `Content-Type` with `--header` (e.g. `--header "Content-Type: application/json"`). Body text is `${QUARTU_*}`-expanded locally like header values, sent over TLS and stored in D1 — the Worker needs it to fire — but API/web/CLI reads always redact it (`•••`); `show` reports only `Body: set`. Body-bearing jobs require an `https://` URL. Arbitrary shell/container execution in the cloud remains a non-goal by platform design: Cloudflare Workers cannot run local commands, so cloud jobs stay HTTP-only.
- **Expected status:** `--expect-status <code>` (100–599) makes success require that exact status instead of the default 2xx/3xx rule.
- **Headers:** repeatable `--header "Name: value"` (or `Name=value`). Values are `${QUARTU_*}`-expanded locally from your environment, so `--header "X-Cron-Secret:${QUARTU_CRON_SECRET}"` keeps the secret out of shell history. Expanded values are sent over TLS and stored in D1 — the Worker needs them to fire — but API/web/CLI reads always redact them (`•••`); `show` lists header names only. Header-bearing jobs require an `https://` URL.
- **Timeout:** `--timeout <seconds>` (1–300, default 60) sets the per-run fetch timeout for slow endpoints.
- **Jitter:** `--jitter <seconds>` (0–300, default 0) delays each scheduled fire by a random 0–N seconds (web/API field `jitterSeconds`, alias `jitter`). The Worker uses a stable per-occurrence offset so each occurrence fires exactly once; manual runs are never delayed.
- **Body-aware success:** `--expect-body-prefix "<text>"` makes a run fail unless the trimmed response body starts with that text — useful when an endpoint returns 200-progress text but only signals completion with specific wording.

Example (idempotent migration sequence; stagger cron minutes to sequence dependent jobs):

```bash
export QUARTU_CRON_SECRET=…   # never put the literal in a script committed to git
quartu add-http pp-api    --url https://prempredict.vercel.app/load/api --cron "0 * * * *" --timezone UTC --header "X-Cron-Secret:${QUARTU_CRON_SECRET}" --timeout 60
quartu add-http pp-teams  --url https://prempredict.vercel.app/load/table/teams --cron "1 * * * *" --timezone UTC --header "X-Cron-Secret:${QUARTU_CRON_SECRET}" --timeout 60
quartu add-http pp-scores --url https://example.com/scores --cron "5,35 * * * *" --timezone UTC --header "Authorization:Bearer ${QUARTU_CRON_SECRET}" --timeout 120 --expect-body-prefix "Leaderboard cycle complete."
quartu add-http hook-receiver --url https://example.com/hooks/daily --cron "10 2 * * *" --method POST --header "Content-Type: application/json" --header "X-Cron-Secret:${QUARTU_CRON_SECRET}" --body '{"event":"daily"}' --expect-status 201
```

Note: `--header`/`--body` expansion happens on **this** machine before the request; the server stores the expanded values. Treat the Quartu D1 (and machine tokens) accordingly — both are redacted on reads but present in D1.

## Cloudflare crons

`quartu import-cloudflare [paths...]` walks the given paths (skipping `node_modules`, `.git`,
`dist`, `.svelte-kit`, `.wrangler`) for wrangler configs and reads `triggers.crons`
(JSON/JSONC comments and trailing commas tolerated; TOML `[triggers] crons = [...]` multiline
arrays supported). Each cron becomes one cloud job — `nativeId` is `<worker>:<cron>` (worker =
top-level `name`, else the directory basename), `timezone: "UTC"`, `target: "cloud"`,
`source: "cloudflare"` — pushed via `POST /api/v1/cloud/sync` with your machine token.

Note the server upserts by `(source, nativeId)` and **prunes Cloudflare jobs no longer
reported**, so run it from a tree containing all the wrangler configs you want kept.
`--dry-run` (no machine config needed) prints what would be synced.

## Global flags

- `-c, --config <path>` — config file path.
- `--json` — stdout carries **only** JSON; progress/warnings go to stderr.
- `--quiet` — suppress tables/progress, keep errors.

## Exit codes

| Code | Meaning                                                                                                                                                    |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Success                                                                                                                                                    |
| `1`  | A run/check failed (job exit non-zero, server check failed, native-scheduler create/delete failed — including `uninstall` of an entry that does not exist) |
| `2`  | Config/tool error (missing/invalid config, doctor config failure, unknown job, bad flags)                                                                  |

## Security notes

- All `/api/v1` calls use `Authorization: Bearer <machine-token>`. Tokens authorize reporting
  and definition sync for that machine, plus reading the (single-owner) registry and managing
  HTTP jobs (`list`/`show`/`status`/`runs`/`machines`/`add-http`/`enable`/`disable`/`delete`) —
  commands are never pushed-and-executed remotely, and the local-sync endpoint still cannot
  mint server-executed jobs (HTTP creation is its own endpoint).
- Local commands and run output never leave the machine: sync sends only a
  SHA-256 fingerprint of each command, and run reports carry only exit code +
  timing. What the server does learn is job metadata — names, schedules,
  timezones, enabled state, and run times/exit codes. Prefer `${QUARTU_*}` env
  references over literals in commands regardless.
- Local scan/install support Windows (Task Scheduler `\Quartu\` tasks) and Linux/macOS (user
  crontab lines tagged `# quartu:<segment>`). Only Quartu-tagged entries are discovered,
  replaced, or removed; foreign scheduler entries are never touched. systemd user timers and
  launchd are intentionally not backends — the user crontab is the common denominator.

## Development

```bash
npm install
npm run dev -- --help   # tsx src/cli.ts
npm run build           # tsup -> dist/cli.js
npm test                # vitest
npm run typecheck
```
