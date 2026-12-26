# Architecture — per-file rationale

Why each module exists and what it owns, so a change lands in the right file. The rules are in
[AGENTS.md](../AGENTS.md#rules).

## Layout

- `src/cli.ts` — the CLI's thin root. Before [citty](https://github.com/unjs/citty) sees anything,
  `--home`/`--project` are applied (`src/cli/args.ts`) and the curated dispatch (`help`/`version`,
  `unknown command`, the `-p 4000` shorthand for `up`) is decided, because `#src/helpers/paths.ts`
  resolves at import time. So its static imports are only node builtins, citty and path-free local
  modules; every command is a lazy `() => import('#src/cli/<command>')` in `subCommands` and may use
  static `#src` imports. After a command name only the flag forms (`--help`/`-h`, `--version`/`-v`)
  count, never a bare `help` (`init --name help`). The hidden `__nanny` is dispatched by an early branch. `runMain` is
  unused because it prints its own error shape instead of `fail()`'s. `src/cli/io.ts` owns prompts and
  colours.
- `src/index.ts` — `runControlPlane()`: wiring, startup guards (exposure, free port, live run.json),
  `run.json`, signals.
- `src/app.ts` — the Hono root, chained routes only. `/_hh` is mounted before the `/api/*` auth guard
  (a local `down` uses run.json's token, not a session). `AppType` is what `hc<AppType>` clients and
  the OpenAPI document derive from.
- `src/openapi.ts` — `/openapi/spec.json`, generated from the ArkType schemas the routes validate with,
  and the `/openapi/ui` reference. Both sit outside `/api`: a UI author reads the spec before logging in.
- `src/api/**` — one file per URL group (`$.routes.ts` = several routes), mirroring the path.
- `src/shared/` — `contracts.ts` re-exports every ArkType schema from `contracts/`, which never imports it back; `shape.ts`
  the plain-object predicate; `proxy-form.ts`/`ddns-form.ts` the forms both UIs edit; `fields.ts` the
  server form's textarea round-trips; `error-message.ts` the one rendering of a caught value;
  `cpu-scale.ts` and `host-readings.ts` the reading rules ([READINGS.md](READINGS.md)).
  In `contracts/`, imports go one way: `common` and `activity`, then `servers`, `jobs` and `settings`, then
  `views` and `responses`. A cycle can collapse an inferred type to `any`, which still compiles, so
  `test/shared/contract-types.test.ts` checks the deepest ones.
- `src/config/` — `settings.ts` (`GlobalSettingsStore`: `.hh/settings.json`), `store.ts`
  (`WorkspaceStore`: a workspace's `settings.json` + `servers.config.json`, reporting
  `configError`/`configWarnings` instead of throwing), `jobs.ts` (`jobs.config.json`), `workspaces.ts`
  (the registry), `layout.ts` (refuses a pre-workspace home), `schema.ts` (on-disk shapes + `meta`),
  `parse.ts` (tolerant readers), `patch.ts` (merge helpers), `migrations.ts` (schema constant and
  ordered steps), `accounts.ts`, `secrets.ts`/`seed.ts`.
- `src/providers/` — stateless leaves: `process` (spawn, `terminate`), `port` (probe, holder lookup),
  `proc` (sampler, process-tree ownership), `docker` (a compose entry's containers and one batched
  `docker stats`), `identity` (is a port holder this entry's successor), `nanny` (a persistent entry's
  spec/state files), `log-tail`, `ddns/`, `proxy/` (the engines; the route model stays the panel's),
  health-check, host, telegram, archive.
- `src/services/` — stateful orchestration. `panel` holds one `WorkspaceRuntime` per workspace and
  builds the single aggregate state frame; every per-workspace service hangs off it.
- `src/middleware/auth.ts` — the `/api/*` guard and `requestIdentity()`, the one place credentials are
  read (`hh_session` cookie or `Authorization: Bearer`), verified from the secrets file on every request.
- `src/middleware/loopback.ts` — the client-address helpers; whether srvx's address means anything is
  decided by `trustProxy`.
- `src/helpers/` — the bottom of the import graph (may read `providers`, `config`, `middleware`,
  `shared`). `daemon`'s loopback probe bypasses `fetch`, so a self-signed TLS pair still answers.
  Before adding a formatter, reuse `src/shared/ui-format.ts` or an existing one.
- **The UI builds precompile every schema** (`@ark/aot`, in `uis/vite.shared.ts`), so arktype's parser is not
  shipped; dev, tests and the server run arktype itself. A schema is defined before it is used, across files too:
  the build does not catch that, and the page fails to load. A build error names what the precompiler cannot read. The server stays dynamic: its
  settings schemas render defaults into JSON Schema, which cannot be precompiled yet. `@ark/aot` needs
  exactly the `arktype` version in the lockfile, so bump both together.
- **Config history:** the three config stores record each difference in `src/config/change-log.ts` (its
  `AsyncLocalStorage` knows whose request it is). `src/services/config-undo.ts` turns an undo into calls to
  the ordinary `/api` routes, run as the caller, so it needs no rules or side effects of its own. A new
  settings group must be added there.
- `uis/<name>/` — Vite + Vue 3 + Tailwind v4 through `uis/vite.shared.ts`. Aliases: `@` → the UI's
  `src`, `@shared` → `src/shared`, `@ui-shared` → `uis/shared`, `@server` → `src` (**types only**).
  `public/ui.json` is its identity.
- `uis/shared/` — Vue code every UI here needs: late-answer guards, unsaved-edit guards, the session,
  the state stream. **Logic without Vue goes to `src/shared` instead.** A composable takes the API
  calls it makes and returns facts, never wording; templates, styles and text stay in each UI.
  Not a UI, so it has no `vite.config.ts` or `tsconfig.json`; each UI's typecheck covers it.
- `bin/home-hosted.mjs` — runs `dist/cli.js`, or `src/cli.ts` through tsx when unbuilt (a linked checkout).
- `scripts/` — build (`build-uis`, `build-locales`, `build-brand`, `build-social-preview`,
  `build-types`, `capture-media`, `dev`) and gates (`quickcheck`, `typecheck-uis`,
  `check-release-version`, `release-notes`, `check-doc-links`, `stamp-uis`).
- `docs/` — topic docs, `mockups/*.html`, and `media/*` from `pnpm run media` (a build artifact).

## Where a feature starts

| Feature | Start at | Also |
| --- | --- | --- |
| process lifecycle | `src/services/supervisor.ts` (start, spawn, adopt, the tick), one concern per module in `src/services/supervisor/`: `stop.ts`, `exit.ts` (record, retry or crash), `start-dependencies.ts`, `deploy.ts`, `health.ts`… | `src/providers/process.ts`, `port.ts`, `proc.ts`, `identity.ts`; persistent entries in `src/services/nanny.ts` and `src/providers/nanny.ts` |
| CPU and memory history | `src/services/usage.ts` (recorder, retention, reads), fed by `sampleResources` | `GET /api/servers/:id/usage`, `src/shared/usage-history.ts`, `src/shared/usage-chart.ts`, `uis/shared/useUsageHistory.ts` |
| jobs | `src/services/jobs.ts` (the run), `src/services/scheduler.ts` (the tick), `src/config/jobs.ts` | `src/shared/cron.ts`, `src/api/jobs.ts`, `src/cli/job.ts`, the Jobs page in both UIs |
| deploy | `src/services/deploy.ts` (the steps), `step-output.ts` (a failed step's last lines: bounded, masked, for the caller alone), `src/services/supervisor/deploy.ts` (the entry's side, the restart) | `deploy` on `serverSchema`, `src/cli/run-deploy.ts` (the wait: `awaitDeployed` in `server.ts`; the request limit: `deploy-limit.ts`), both UIs' server forms |
| secret environment | `src/config/secrets.ts`, `secretEnv` on `serverSchema` and `jobSchema` | `src/cli/secret.ts`, the secret block in both UIs |
| accounts and scopes | `src/config/accounts.ts` (records, hashing), `src/services/auth.ts` (sessions), `src/middleware/token-scope.ts` (the limits) | `src/shared/api-scopes.ts`, `src/api/auth/$.routes.ts`, `src/cli/account.ts`; `src/config/shared-account.ts` (the one credential local agents share) |
| backups and restore | `src/services/backups.ts` (the service), in `src/services/backups/`: `capture.ts` (what goes in), `entries.ts` (the selection tree), `restore.ts` → `restore-plan.ts` and `restore-data.ts`, `archives.ts` (the listing), `retention.ts`, `schedule.ts`, `offsite.ts` | `src/providers/archive.ts`, `src/helpers/copy-tree.ts`, `src/cli/backup.ts` |
| reverse proxy | `src/services/proxy.ts` (apply, revert, sync, start/stop order), `proxy-config.ts` (Caddy JSON), `proxy-routes.ts` (what a route dials), `proxy-engine-process.ts`, `proxy-engine-binary.ts` (download, integrity), `proxy-ports.ts`, `proxy-status.ts`, `proxy-dns01.ts`, `proxy-certificates/` | `src/shared/proxy-form.ts` (both UIs' form), `src/cli/proxy.ts` |
| a DDNS provider | one file in `src/providers/ddns/` and a line in its `index.ts` | the form and validation follow from its metadata; `docs/DDNS.md` |
| notifications | `src/services/notifications.ts` | `src/providers/telegram.ts`, `webhook.ts` |
| a panel-wide alert, once per change of state | `src/services/standing-alerts.ts` (the durable record) | `backup-alerts.ts`, `certificate-alerts.ts`; `ScheduleReporter` in `backups/schedule.ts` is the backup hook |
| the agent skill | `src/helpers/agent-skill.ts` (the text), `agent-skill-install.ts` (roots, refresh) | `src/cli/skills.ts` |
| import from pm2 or compose | `src/cli/import-plan.ts` (read), `import-write.ts` (write) | `src/providers/docker.ts` (compose parse) |
| a whole UI | `uis/<name>/` with a `vite.config.ts` from `uis/vite.shared.ts` and `public/ui.json` | `node scripts/build-uis.mjs <name> --zip`; the contract is `docs/UI_CREATION.md` |

## What both UIs share

- A module moves into `src/shared/` when its dependencies resolve there; it stays out when it would
  import upward (a typed `hc<AppType>` client needs `src/app.ts`, so the UIs use the shared client).
- Reactive values are detached with `clonePlain` (`clone.ts`), so form logic is shared and only the
  render stays per-UI. A UI-only helper whose signature differs per product (`formatBytes`,
  `formatDateTime`) may stay per-UI; that carve-out does not apply inside `src/`.
- An exported type name in `src/shared` is declared once across `src/` and the UIs
  (`test/shared/ui-parity.test.ts`); a function name may repeat across layers.
- **Moving code means moving its tests**: `src/shared` has a 95% coverage floor.

## UI versioning

`ui.json`'s `version` is bumped once per commit that alters what a UI ships (`src`, `public`, build
inputs; not `test/`): patch for a fix, minor for a feature, **major only for a rewrite or restyle**.
`ui-update` prints it against the release it offers. `scripts/stamp-uis.mjs` checks it in the
pre-commit hook (deleted files count) and writes nothing.

`tag` and `unix` are build provenance: `build-uis.mjs` stamps them into `dist/ui.json`
(`HHOSTED_UI_TAG` in the release, else `v<package version>`). Never commit them: a recorded tag made
`ui-update` reinstall the same UI on every boot.

**A shared contract is a build input the hook cannot see.** A `src/shared` change bumps every UI that
*calls* the changed export at runtime (`serverPatchSchema` is validated client-side), not one that
uses it as a type only (`serverSchema`).

## UI strings

- `uis/<name>/i18n/sheets/*.csv` is the source (one row per string, one column per language);
  `scripts/build-locales.mjs` merges them into the ignored `i18n/generated/*.json` and folds plural
  rows (`key[one]`, …) into CLDR forms.
- A sheet is named after its keys' prefix (`settings.ddns.csv`). `uis/stock/test/i18n-catalog.test.ts`
  enforces the home, a size budget and no duplicate key.
- `uis/stock/test/untranslated-copy.test.ts` and `toast-copy.test.ts` fail on literal copy; a guard
  over **both** UIs belongs in `test/shared/` (`commands-in-copy.test.ts`).

## How to test

A component test mounts under `// @vitest-environment happy-dom`; `@/…` resolves from the UI that
asks, so each UI's tests import its own components. `uis/shared/test/` tests what both use.
