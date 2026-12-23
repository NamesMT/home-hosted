# AGENTS.md

`home-hosted` is a Node 24 / TypeScript control panel for self-hosted servers. `up` starts a Hono/srvx
server (default `127.0.0.1:3999`) that supervises each workspace's `servers.config.json`, serves a
replaceable static UI, and exposes everything over `/api` (OpenAPI at `/openapi/spec.json`). The
product promise is **a robust core others build on**: the API, its SSE frames and its spec are the
contract, and the two UIs in `uis/` are ordinary clients of it. pnpm; user docs in `README.md` and
`docs/`.

## Layout

| Path | Owns |
| --- | --- |
| `src/cli.ts`, `src/cli/*` | the CLI; one lazy-loaded module per command. `--home`/`--project` are applied before any `#src` path module loads |
| `src/index.ts` | `runControlPlane()`: all wiring, startup guards, `run.json`, signals. The only wiring, except `src/cli/backup-offline.ts`'s smaller graph for `backup` with no panel running |
| `src/app.ts` | the Hono root, one chained expression (that is what keeps `AppType` typed). Middleware order: host guard → `/_hh` + `/_acme` (own auth) → `/api/*` auth guard → routes |
| `src/api/*` | one route factory per URL group |
| `src/services/*` | stateful orchestration: `panel` (one `WorkspaceRuntime` per workspace), `supervisor`, `proxy`, `proxy-config`, `acme-challenge`, `backups`, `ddns`, `notifications`, `auth`, `exposure`, `ui`, `ui-update`, … |
| `src/providers/*` | stateless leaves returning plain data: processes, ports, docker, host vitals, DDNS providers, archive, … |
| `src/config/*` | settings/workspace stores, parsing, patches, migrations, secrets |
| `src/helpers/*` | cross-layer utilities: `paths`, `daemon` (run.json + loopback probe), `error`, `validator`, `atomic`, `template`, `env-file`, `config-text`, `logger`, `factory`, `openapi`, … Below `services`/`api`/`cli`; may read `providers`, `config`, `middleware`, `shared`. Look here before writing a utility, and add one only when it is genuinely cross-layer |
| `src/middleware/*` | `host` (DNS-rebinding guard), `auth` (session/token, CSRF), `loopback` (what counts as "this machine") |
| `src/mcp/*` | the MCP server: `protocol.ts` (JSON-RPC, both protocol eras, no transport), `tools.ts` (each tool a call on `/api`) and `output.ts` (the boundary around process output). No Node imports: `src/cli/mcp.ts` (the stdio bridge) answers from it while the panel is down. `src/api/mcp.ts` is the HTTP transport |
| `src/shared/*` | the only code both the panel and the UIs may import: `contracts.ts` (every ArkType schema), the API client, formatters, form logic. Imports flow into it, never out. Not every member is used by both sides. **No Vue, no `node:`** |
| `uis/<name>/` | Vite + Vue UIs: `stock` ships in the package, `noc-console` is a release asset |

Depth on module rationale: [`.agentDocs/ARCHITECTURE.md`](.agentDocs/ARCHITECTURE.md). Traps already
paid for, with causes: [`.agentDocs/GOTCHAS.md`](.agentDocs/GOTCHAS.md) — read the section for the
area you touch. Compatibility and migrations: [`.agentDocs/COMPATIBILITY.md`](.agentDocs/COMPATIBILITY.md).
Releasing: [`.agentDocs/RELEASING.md`](.agentDocs/RELEASING.md), with upgrade notes in
[`.agentDocs/UPGRADING.md`](.agentDocs/UPGRADING.md).

## Where things are — by task

| You need to… | Start at | Also touch |
| --- | --- | --- |
| add/change an API route | `src/api/<group>.ts`, or `src/api/<group>/$.routes.ts` for `auth`, `servers`, `workspaces` (chained factory) → mounted in `src/app.ts` | request/response schemas in `src/shared/contracts.ts`; `describeRoute` + `jsonBody`; a test in `test/api/` (`test/api/fixture.ts` builds a full app) |
| add a server field | `serverSchema` + its patch schema in `src/shared/contracts.ts` | merge keys in `src/config/patch.ts` if nested; the forms in `uis/stock/src/components/server/` **and** `uis/noc-console/src/lib/serverForm.ts`; `docs/SERVERS.md`; `test/shared/contracts.test.ts` |
| add a panel/workspace setting | the schema + patch in `contracts.ts`, the store in `src/config/settings.ts` or `store.ts` | the view in `src/services/state.ts`; `uis/stock/src/components/settings/settingsForm.ts` (+ its section `.vue`) and `uis/noc-console/src/views/*SettingsView.vue` |
| change process lifecycle | `src/services/supervisor.ts` (the state machine); one concern per module in `src/services/supervisor/` (`entry`, `spawn`, `port-preflight`, `health`, `persistent`, `compose`, `records`, `pending-load`, `job-run`, `output`, `restart-required`, `view`) | `src/providers/process.ts`, `port.ts`, `proc.ts`, `identity.ts`; persistent entries in `src/services/nanny.ts` + `src/providers/nanny.ts`; tests in `test/services/supervisor.test.ts` (real child processes) |
| add a DDNS provider | one file in `src/providers/ddns/` + a line in its `index.ts` | the settings form and validation follow from the provider's metadata; `docs/DDNS.md` |
| add a notification channel | `src/services/notifications.ts`, `src/providers/telegram.ts` / `webhook.ts` | `docs/NOTIFICATIONS.md` |
| raise a panel-wide alert once per change of state | `src/services/standing-alerts.ts` (the durable record), `backup-alerts.ts`, `certificate-alerts.ts` | `ScheduleReporter` in `backups.ts` is the hook for a scheduled backup; `docs/NOTIFICATIONS.md` |
| touch backups/restore | `src/services/backups.ts`, `src/services/backups/offsite.ts` (off-site copies), `src/providers/archive.ts`, `src/helpers/copy-tree.ts` | `src/cli/backup.ts` (CLI), `docs/BACKUPS.md` |
| touch the reverse proxy | `src/services/proxy.ts` (engine, routes, sync), `src/services/proxy-config.ts` (Caddy JSON) | `src/shared/proxy-form.ts` (both UIs' form), `docs/REVERSE_PROXY.md` |
| add a CLI command | `src/cli/<command>.ts`, registered lazily in `src/cli.ts` (`subCommands`, help text) | output helpers in `src/cli/io.ts` (`fail`, `refusal`, `invocation`); `docs/CLI.md` + the README CLI table |
| change the published client | `src/client.ts` (runtime, imports the server for types only) | `vite.client.config.ts` (bundle), `scripts/build-types.mjs` (declarations, `#src` rewritten); `test/api/client.test.ts`; `docs/API.md` |
| add a UI string | a row in `uis/stock/i18n/sheets/<key-prefix>.csv` with **all 9 language columns** | `pnpm run build:locales`; noc-console is English-only and inline |
| add a whole UI | `uis/<name>/` with a `vite.config.ts` from `uis/vite.shared.ts` and `public/ui.json` | `node scripts/build-uis.mjs <name> --zip`; contract in `docs/UI_CREATION.md` |
| add or change a job / the scheduler | `src/services/jobs.ts` (the run), `src/services/scheduler.ts` (the tick), `src/config/jobs.ts` (`jobs.config.json`) | `src/shared/cron.ts`, `src/api/jobs.ts`, `src/cli/job.ts`; the Jobs page in both UIs; `test/services/jobs.test.ts`, `scheduler.test.ts`, `test/shared/cron.test.ts`, `test/cli/job.test.ts`; `docs/JOBS.md` |
| touch accounts or scopes | `src/config/accounts.ts` (records, hashing), `src/config/secrets.ts` (the 0600 store), `src/services/auth.ts` (sessions), `src/middleware/token-scope.ts` (the workspace limit) | `src/shared/api-scopes.ts`, `src/api/auth/$.routes.ts`, `src/cli/account.ts`, `src/cli/token.ts`, `src/cli/account-shared.ts` with `src/config/shared-account.ts` (the one credential local agents share); `test/middleware/token-scopes.test.ts`, `test/services/auth.test.ts`, `test/cli/account.test.ts`; `docs/SECURITY.md` |
| touch a server's or job's secret env | `src/config/secrets.ts`, `secretEnv` on `serverSchema`, `src/cli/secret.ts` | the secret block in both UIs' server forms; `test/config/server-secret-env.test.ts`, `test/api/server-secrets.test.ts`, `test/cli/secret.test.ts`; `docs/SERVERS.md`, `docs/SECURITY.md` |
| touch deploy | `src/services/deploy.ts`, `src/cli/run-deploy.ts` | `deploy` on `serverSchema`; both UIs' server forms; `test/services/deploy.test.ts`, `test/api/deploy-route.test.ts`, `test/cli/deploy.test.ts`; `docs/SERVERS.md`, `docs/CLI.md` |
| add or change an MCP tool | one entry in `MCP_TOOLS` (`src/mcp/tools.ts`): an ArkType input, the `/api` route it calls, a compact answer | `test/mcp/protocol.test.ts`, `test/api/mcp.test.ts`; the tool list in `docs/CLI.md#mcp` |
| touch the agent skill | `src/helpers/agent-skill.ts` (the text), `src/helpers/agent-skill-install.ts` (roots, refresh), `src/cli/skills.ts` | `test/helpers/agent-skill*.test.ts` (the body is checked against `src/cli.ts`), `test/cli/skills.test.ts`; `docs/CLI.md#skills` |
| touch import (pm2 / compose) | `src/cli/import.ts`, `src/cli/import-plan.ts` (read), `src/cli/import-write.ts` (write) | `src/providers/docker.ts` (compose parse); `test/cli/import.test.ts`, `import-plan.test.ts`; `docs/CLI.md` |

A provider that is a **directory** needs its own `package.json#imports` entry (`#src/*` maps files,
and Node refuses a directory import).

## State

Everything lives in `$HHOSTED_HOME/.hh` (default `~/.home-hosted/.hh`, mode `0700`). Panel-wide:
`settings.json`, `workspaces.json`, `.control-secrets.json` (0600), `.tls/`, `.backups/`, `.ui/`,
`.logs/`, `.proxy/`, `.alerts/`, `run.json` (0600), `update-check.json`. Per workspace, `.hh/<id>/`: `settings.json`,
`servers.config.json`, `jobs.config.json`, `.secrets.json` (0600), `.logs/`, `.state/` (nanny state,
`<id>.run.json`, `ddns.cache.json`). The package ships no servers: never commit a config, seed entry or
path naming one.

**`src/helpers/paths.ts` resolves `dataRoot` once, at module load**, so a test cannot redirect it by
setting `HHOSTED_HOME` in its own body. `test/support/test-home.ts` (`setupFiles`) gives each test file
a throwaway home first, and `test/support/real-home-guard.ts` fails the run if the real one changed. A
test that sets or deletes the variable itself restores it.

**A caller that only reads a store loads it with `{ write: false }`.** A bare `load()` seeds every
missing file, so a command that promises to look (`backup list`, a backup plan, `status`) creates
`.hh` and its configs as a side effect. New directories under `.hh` go through `ensureStateDir()`
(`0700`), never a bare `mkdirSync`.

## Commands

```sh
pnpm dev                       # panel :6600 + stock UI dev server :6601, state in .dev-state/, account `default` / `dev`
pnpm dev --ui noc-console      # another UI; --home/--port/--ui-port override
pnpm run cli <command>         # any CLI command against .dev-state/ — never ~/.home-hosted
pnpm run quickcheck            # eslint + tsc + vue-tsc + doc links, in parallel and cached (~10 s warm)
pnpm exec vitest run <files>   # targeted tests
pnpm run check:fast            # the inner loop: cached quickcheck + only the tests your changes reach
                               #   (vitest --sinceLastRun) and those that failed last time
pnpm run check                 # THE GATE: quickcheck + everything + coverage floors. Before pushing
pnpm run build                 # dist/cli.js + the stock UI
pnpm run build:uis             # every UI, zipped into uis/dist/
pnpm run build:locales         # i18n/sheets/*.csv -> the git-ignored generated catalogs
pnpm run smoke                 # boot the BUILT panel and walk every route in Chromium
pnpm run verify:actions        # boot the BUILT panel and walk every MUTATING action over the API
pnpm run audit:auth            # against a running panel: no write route is open, and a session reaches it
pnpm run bench:ci              # the agent benchmark's fixture (docs/demo/benchmark/) — MANUAL ONLY
pnpm run bench:suite           # one benchmark suite against a real model (spends credit) — MANUAL ONLY
pnpm audit --prod --audit-level=high   # shipped dependencies carry no high advisory (CI runs this)
```

- **Which gate when:** `check:fast` after each change; `check` once before pushing. `check:fast`
  follows imports, so a change only a spawned CLI or a source scan sees waits for `check`. CI on a
  push runs only the tests its changes reach (`test.yml`); the whole suite runs on a manual dispatch
  and in every release.
- **`smoke`** (not part of `check`; CI runs it in `smoke.yml`) after any change under `uis/`;
  **`verify:actions`** (own throwaway home, cleans up) after a request or response shape changes.
  Both use the **built** panel: `pnpm run build` first.
- **The benchmark is manual, forever.** `bench:ci`, `bench:suite` and `bench:matrix` boot a panel,
  listen on ports and write to a throwaway home, and the model runs spend credit: never add any of them
  to `check`, `check:fast` or CI. They refuse a stale `dist/`; run `pnpm run build` first.
  `docs/demo/BENCHMARK-PLAN.md` describes the arms.
- A dev instance you start by hand stays in the **6xxx** range; never assume 3999 is free — the user
  may have a real panel there. Tests take ports from the per-worker blocks in `test/support/ports.ts`.
- `pnpm-workspace.yaml`'s `allowBuilds` is load-bearing: dropping an entry makes `pnpm install` exit 1.
- Running the Caddy engine writes the host's trust store (a root CA per engine data dir). Use the
  stubs in tests; if you run it against a scratch home, remove the root it installed.

## Rules

- Keep integrations in their own projects. A client chooses its own skills root with `skills --dir`.
  The panel owns general commands, API contracts and portable instructions.

These are the ones that prevent real defects. Break one only with a reason in the commit message.

**API contract**
- ArkType at every runtime boundary, declared as `lazy(() => type(...))` with no schema call at module
  level (import cost; see GOTCHAS). Routes use `validate(...)` + `c.req.valid(...)`. **Request schemas
  reject undeclared keys** (including query strings); **response schemas never do**, and a new response
  field is optional (`'x?'`) — an upgraded UI may talk to an older panel and vice versa.
- Every failure is a `DetailedError`, rendered as `{ message, code, detail? }` by `src/helpers/error.ts`.
  Lifecycle refusals additionally carry `ok:false, error` for old clients. Never hand-roll an error body.
- Document every route (`describeRoute` + `jsonBody(schema)`). Per-route security and guard responses
  are added centrally in `finishSpec` (`src/openapi.ts`).
- Patch schemas carry no defaults; nested groups merge key by key and `null` clears a key. Lists in a
  patch are replaced whole, so a form sends a list only when *it* changed it.
- **A patch schema is hand-written, never `.partial()`ed from its config schema**: ArkType keeps
  defaults through `.partial()`, so a derived patch overwrites stored values nobody sent. Add a field to
  both; `test/shared/patch-guard.test.ts` catches a missed one.
- **A merged schema's strictness comes from the ARGUMENT of `merge`**: write
  `extra.merge(workspaceQuerySchema)` (strict schema last), or a misspelt `?worspace=` silently runs
  against the default workspace. (`src/helpers/workspace.ts`)
- `test/shared/contracts.test.ts` pins schema boundaries and patch/schema parity — update it with any
  schema change.

**Security**
- Never expose beyond loopback without auth and a non-default password: `checkExposure()` and
  `checkProxyExposure()` are the one rule, at startup, on every settings write, and in the UI.
- "This machine" means `isLoopbackRequest()`: a loopback peer **without** forwarding headers. Never
  test the peer address alone — the panel's own proxy connects from 127.0.0.1. It is a **heuristic, not
  a guarantee** (a proxy that strips the headers looks local), so never describe it as one, and never
  build a second trust rule on it.
- A public `Host` must be declared (`control.allowedHosts`) or be a panel proxy route (`createHostGuard`).
- An API token is full admin (it can run commands through entries). Do not document it as less.
- Secrets never enter a config file; secret files are 0600 and written with `writeFileAtomic`.
- A credential is scoped to its origin: a token is sent only to the host it belongs to, over https.
- A restore writes only where a config declares; symlinks are never recreated or followed out of a
  declared path; permission bits travel, setuid does not.

**Processes**
- Only free a port from a **fresh** lookup, never a pid quoted in a message, and refuse anything the
  panel supervises. Decide liveness with `runtimeLiveness`/`processLiveness` (pid + start time), never
  `isProcessAlive` alone — pids are recycled.
- Only the `kill` conflict policy may touch a process the panel cannot identify.
- An entry's async lifecycle (start, stop, probe, readiness) must re-check that the run it began is
  still current after every `await`; a stop that lands mid-start must win.
- `health`/`healthFailures`/`unhealthySince` change together (`setHealth`/`resetHealth`); readings
  that belong to a process go when it does (`endProcessReadings`).
- No per-frame syscalls: the state frame is built every second. Cache host/process reads on their own
  clock, and never call `execFileSync` from a request or frame path.
- Cross-platform is required (Linux, macOS, Windows). Use the shared helpers: `readStateFile` for any
  hand-editable file (BOM/UTF-16), `resolveCommand` for `node_modules/.bin`, `shellQuote` for text a
  person pastes, `invocation()` for a command hint (it carries `--home`).

**Ownership**
- A server id is unique only inside its workspace: key everything (SSE, buffers, routes) by
  `(workspaceId, serverId)`. Reach a workspace's services through `panel.requireWorkspace(id)`.
- A core file never names a particular server. UIs are external clients: nothing in `src/` knows
  their markup, and UIs import `@shared/*` (and `@server` for types only).
- `src/shared` has one declaration per member. `test/shared/ui-parity.test.ts` fails when an exported
  `type`/`interface` name from `src/shared` is redeclared (as a type, interface or const) anywhere in
  `src/` or either UI; a *function* name may repeat across layers.

**Readings**
- A metric or reading with no sample is **absent**, never `0`, on the scrape and in every UI. No
  series ends in `_total`. A verdict uses the threshold the person configured, carried in the frame.
  Depth: [`.agentDocs/READINGS.md`](.agentDocs/READINGS.md).

**CLI**
- One refusal, one message, on stderr; `--json` prints one document on stdout or nothing — except a
  stream, where there is no document to print: `logs --follow --json` emits NDJSON, one
  `{ path, line }` object per line (`src/cli/logs.ts`).
- A numeric flag is a whole decimal integer; a flag the command cannot honour is refused.
- `fail()` exits — never interpolate it.
- The CLI talks to a running panel through `/_hh` (run.json token + loopback), never `/api`.

**UIs**
- UIs move together: a change to `uis/stock`, or to a shared contract it calls at runtime, lands in
  every UI, and each changed UI bumps `public/ui.json` (`scripts/stamp-uis.mjs` enforces it in the
  pre-commit hook; a `src/shared`-only change needs the bump by hand).
- Strings live in `uis/<name>/i18n/sheets/*.csv` (stock: 9 languages). Add a row for every new string
  in every column; never type copy into a template.
- A single on/off setting is a `ToggleSwitch`; a destructive action confirms in a `ConfirmButton`
  popover that names its cost.
- Durations a person edits are seconds when the schema floor is ≥ 1 s (`readSeconds`/`secondsToMsOr`).

## Before you say it is done

1. `pnpm exec tsc --noEmit` and `pnpm exec eslint <files>` are clean (`pnpm exec eslint --fix` fixes style).
2. The tests for the area pass, and a new behaviour has a test you saw **fail without the change**.
3. A schema change updated `test/shared/contracts.test.ts`; a UI change updated **both** UIs and
   bumped each one's `public/ui.json` (minor for a feature, patch for a fix).
4. A new string has all 9 columns; `pnpm run build:locales` ran.
5. User-visible behaviour is described in `README.md` / `docs/` in the same change, and
   `node scripts/check-doc-links.mjs` passes. A change someone must act on gets a section in
   `.agentDocs/UPGRADING.md`.
6. `pnpm run check:fast` while iterating, and `pnpm run check` once before pushing — CI only runs what
   your push reaches, so the full local run is what catches the rest.

## How to work here

- **Check callers before changing anything**, and say so when the impact is unclear.
- **Fix the class, not the instance**: one helper, one guard. Stay inside the task otherwise.
- **Verify before claiming.** Break what a test guards and watch it fail; drive the real thing when a
  stub cannot answer. Never write an identifier, hash, path or version from memory.
- **Report risk with the change**, plus what you could not verify.
- **Docs ship with the change**: a user-visible change updates `README.md`/`docs/` in the same commit.
  User docs are for a person: short first read, depth in `<details>` or a topic doc.
- **Conventional commits.** changelogen derives the changelog and the version; the version rule is in
  [RELEASING.md](.agentDocs/RELEASING.md#which-version-to-dispatch).
- **Concise.** A comment explains non-obvious intent in a line or two; the argument for a change goes
  in the commit message, not the code.

## Decisions already paid for — do not revisit

- **`contracts.ts` keeps the entry groups and the response shapes built on them.** Leaf clusters live in
  `src/shared/contracts/`; moving the rest collapses the inferred types to `{ [x: string]: any }`, which
  still compiles.
- **A doc fact that also lives in code is compared by a test** (commands against `SYNOPSIS`, dev ports
  against `scripts/dev.mjs`, README's entry keys against `serverSchema`, `docs/API.md`'s error codes
  against source). **The guard reads the value from the code, never restates it.**
