# Architecture

What each module owns, so a change lands in the right file. The rules are in [AGENTS.md](../AGENTS.md#rules).

## Layout

Keep dependencies flowing toward shared code. `src/services` orchestrates work, `src/providers`
returns plain data and `src/helpers` holds cross-layer utilities. `src/config` owns stores and migrations.
The stock UI ships in the package. The noc-console UI ships as a release asset.
Both import shared Vue components from `uis/shared` via `@ui-shared`.

- **`src/cli.ts`** applies `--home`/`--project` and picks the command before any `#src` path module loads, so its static imports are
  only node builtins, citty and path-free local modules. Every command is a lazy `import()` in `subCommands`. After a command name
  only the flag forms (`--help`, `--version`) count, never a bare `help`. `src/cli/io.ts` owns prompts and colours.
- **`src/index.ts`**: wiring, startup guards (exposure, free port, live `run.json`), `run.json`, signals.
- **`src/app.ts`**: `/_hh` is mounted before the `/api/*` guard and has its own token. `AppType` feeds the typed clients.
- **`src/openapi.ts`**: `/openapi/spec.json` from the route schemas, and `/openapi/ui`. Both need no credential.
- **`src/api/**`** mirrors the URL path; `$.routes.ts` holds several routes.
- **`src/shared/`**: `contracts.ts` re-exports `contracts/`, whose imports go one way: `common` and `activity`, then `servers`, `jobs`
  and `settings`, then `views` and `responses`. A cycle can turn an inferred type into `any` (`test/shared/contract-types.test.ts`).
  Also here: `proxy-form.ts` and `ddns-form.ts` (the forms both UIs edit), `fields.ts` (textarea round-trips), `error-message.ts` (the
  one rendering of a caught value), `ui-format.ts` (formatters), `cpu-scale.ts` and `host-readings.ts` ([READINGS.md](READINGS.md)).
- **`src/config/`**: `settings.ts` (the panel's `settings.json`), `store.ts` (a workspace's `settings.json` and
  `servers.config.json`; reports `configError` instead of throwing), `jobs.ts`, `workspaces.ts` (the registry), `layout.ts` (refuses a
  pre-workspace home), `schema.ts` (on-disk shapes and `meta`), `parse.ts` (tolerant readers), `patch.ts` (merging), `migrations.ts`,
  `accounts.ts`, `secrets.ts`, `seed.ts`.
- **`src/providers/`**: `process` (spawn, `terminate`), `port` (probe, holder lookup), `proc` (sampler, tree ownership), `docker`,
  `identity` (is a port holder this entry's successor), `nanny` (spec and state files), `log-tail`, `ddns/`, `proxy/` (the engines),
  health-check, host, telegram, archive.
- **`src/services/panel.ts`** holds one `WorkspaceRuntime` per workspace and builds the one state frame.
- **`src/middleware/auth.ts`**: `requestIdentity()` is the one place credentials are read, from the secrets file on every request.
- **`src/helpers/`** is the bottom of the import graph; it may read `providers`, `config`, `middleware` and `shared`. `daemon`'s
  loopback probe bypasses `fetch`, so a self-signed TLS pair still answers.
- **Config history**: the three config stores record each difference in `src/config/change-log.ts`. `src/services/config-undo.ts`
  turns an undo into ordinary `/api` calls run as the caller.
- **Precompiled schemas**: the UI builds compile every schema with `@ark/aot` (`uis/vite.shared.ts`); the server, dev and tests run
  arktype. Define a schema before you use it, across files too: the build does not catch that and the page fails to load. `@ark/aot`
  needs exactly the lockfile's `arktype` version, so bump both together.
- **`uis/<name>/`**: aliases are `@` (the UI's `src`), `@shared` (`src/shared`), `@ui-shared` (`uis/shared`) and `@server` (`src`,
  **types only**). `public/ui.json` is its identity.
- **`uis/shared/`**: late-answer and unsaved-edit guards, the session, the state stream. **Logic without Vue goes to `src/shared`.** A
  composable takes the API calls it makes and returns facts, never wording.
- **`bin/home-hosted.mjs`** runs `dist/cli.js`, or `src/cli.ts` through tsx when unbuilt.
- **`docs/media/*`** comes from `pnpm run media`; do not edit it.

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

- A module moves into `src/shared/` when its dependencies resolve there. It stays out when it would import upward.
- Detach reactive values with `clonePlain` (`clone.ts`): form logic is shared, the render stays per-UI. A UI-only helper
  whose signature differs per UI (`formatBytes`, `formatDateTime`) may stay per-UI.
- An exported type name in `src/shared` is declared once across `src/` and the UIs
  (`test/shared/ui-parity.test.ts`); a function name may repeat across layers.
- **Moving code means moving its tests**: `src/shared` has a 95% coverage floor.

## UI versioning

`ui.json`'s `version` is bumped once per commit that alters what a UI ships (`src`, `public`, build
inputs; not `test/`): patch for a fix, minor for a feature, **major only for a rewrite or restyle**.
`ui-update` prints it against the release it offers. `scripts/stamp-uis.mjs` checks it in the
pre-commit hook (deleted files count) and writes nothing.

`build-uis.mjs` stamps `tag` and `unix` into `dist/ui.json` (`HHOSTED_UI_TAG` in the release, else `v<package version>`).
**Never commit them**: `ui-update` would reinstall the same UI on every boot.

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
