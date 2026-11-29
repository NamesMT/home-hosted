# Architecture — per-file rationale

Why each module exists and what it owns, so a change lands in the right file. Runtime rules and the
state layout are in [AGENTS.md](../AGENTS.md).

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
  `run.json`, signals. **Wiring belongs here and nowhere else.**
- `src/app.ts` — the Hono root, chained routes only. `/_hh` is mounted before the `/api/*` auth guard
  (a local `down` uses run.json's token, not a session). `AppType` is what `hc<AppType>` clients and
  the OpenAPI document derive from.
- `src/openapi.ts` — `/openapi/spec.json`, generated from the ArkType schemas the routes validate with,
  and the `/openapi/ui` reference. Both sit outside `/api`: a UI author reads the spec before logging in.
- `src/api/**` — one file per URL group (`$.routes.ts` = several routes), mirroring the path.
- `src/shared/` — `contracts.ts` (+ `contracts/` leaf clusters) holds every ArkType schema; `shape.ts`
  the plain-object predicate; `proxy-form.ts`/`ddns-form.ts` the forms both UIs edit; `fields.ts` the
  server form's textarea round-trips; `error-message.ts` the one rendering of a caught value;
  `cpu-scale.ts` and `host-readings.ts` the reading rules ([READINGS.md](READINGS.md)).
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
  builds the single aggregate state frame; every per-workspace service hangs off it. **It names no
  server.**
- `src/middleware/auth.ts` — the `/api/*` guard and `requestIdentity()`, the one place credentials are
  read (`hh_session` cookie or `Authorization: Bearer`), verified from the secrets file on every request.
- `src/middleware/loopback.ts` — the client-address helpers; whether srvx's address means anything is
  decided by `trustProxy`.
- `src/helpers/` — the bottom of the import graph (may read `providers`, `config`, `middleware`,
  `shared`). `daemon`'s loopback probe bypasses `fetch`, so a self-signed TLS pair still answers.
  Before adding a formatter, reuse `src/shared/ui-format.ts` or an existing one.
- `uis/<name>/` — Vite + Vue 3 + Tailwind v4 through `uis/vite.shared.ts`. Aliases: `@` → the UI's
  `src`, `@shared` → `src/shared`, `@server` → `src` (**types only**). `public/ui.json` is its identity.
- `bin/home-hosted.mjs` — runs `dist/cli.js`, or `src/cli.ts` through tsx when unbuilt (a linked checkout).
- `scripts/` — build (`build-uis`, `build-locales`, `build-brand`, `build-social-preview`,
  `build-types`, `capture-media`, `dev`) and gates (`quickcheck`, `typecheck-uis`,
  `check-release-version`, `release-notes`, `check-doc-links`, `stamp-uis`).
- `docs/` — topic docs, `mockups/*.html`, and `media/*` from `pnpm run media` (a build artifact).

## What both UIs share

- A module moves into `src/shared/` when its dependencies resolve there; it stays out when it would
  import upward (a typed `hc<AppType>` client needs `src/app.ts`, so the UIs use the shared client).
- Reactive values are detached with `clonePlain` (`clone.ts`), so form logic is shared and only the
  render stays per-UI. A UI-only helper whose signature differs per product (`formatBytes`,
  `formatDateTime`) may stay per-UI; that carve-out does not apply inside `src/`.
- The duplicate-declaration guard is described in [AGENTS.md](../AGENTS.md#rules) (Ownership).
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
asks, so each UI's tests import its own components.
