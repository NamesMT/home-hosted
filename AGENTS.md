# AGENTS.md

`home-hosted` is a Node 24 / TypeScript control panel for self-hosted servers. `up` starts a Hono/srvx
server (default `127.0.0.1:3999`) that supervises each workspace's `servers.config.json`, serves a
replaceable static UI, and exposes everything over `/api` (OpenAPI at `/openapi/spec.json`). The API,
its SSE frames and its spec are **the contract others build on**; the two UIs in `uis/` are ordinary
clients of it. pnpm; user docs in `README.md` and `docs/`.

Read when you need it:

- [ARCHITECTURE.md](.agentDocs/ARCHITECTURE.md): what each module owns, and where each feature starts.
- [GOTCHAS.md](.agentDocs/GOTCHAS.md): traps already paid for. **Read the section for the area you touch.**
- [READINGS.md](.agentDocs/READINGS.md): metrics and gauges.
- [COMPATIBILITY.md](.agentDocs/COMPATIBILITY.md): configs, API changes and migrations.
- [RELEASING.md](.agentDocs/RELEASING.md) and [UPGRADING.md](.agentDocs/UPGRADING.md): releases and upgrade notes.

## Layout

| Path | Owns |
| --- | --- |
| `src/cli.ts`, `src/cli/*` | the CLI; one lazy-loaded module per command. `--home`/`--project` are applied before any `#src` path module loads |
| `src/index.ts` | `runControlPlane()`: the only wiring, except `src/cli/backup-offline.ts`'s smaller graph for `backup` with no panel running |
| `src/app.ts` | the Hono root, one chained expression (that keeps `AppType` typed). Host guard → `/_hh` + `/_acme` (own auth) → `/api/*` auth and scope guards → routes |
| `src/api/*` | one route factory per URL group |
| `src/services/*` | stateful orchestration; `panel` holds one `WorkspaceRuntime` per workspace |
| `src/providers/*` | stateless leaves returning plain data |
| `src/config/*` | settings/workspace stores, parsing, patches, migrations, secrets |
| `src/helpers/*` | cross-layer utilities, below `services`/`api`/`cli`. Look here before writing one |
| `src/middleware/*` | host guard, auth, token scopes, audit, body limit, `loopback` (what counts as "this machine") |
| `src/mcp/*` | the MCP server, no Node imports. Transports: `src/api/mcp.ts` (HTTP), `src/cli/mcp.ts` (stdio) |
| `src/shared/*` | the only code both the panel and the UIs import. Imports flow into it, never out. **No Vue, no `node:`** |
| `uis/<name>/` | Vite + Vue UIs: `stock` ships in the package, `noc-console` is a release asset |
| `uis/shared/` | Vue code every UI here needs, as `@ui-shared/*`. Not a UI: no `vite.config.ts`, no `tsconfig.json`, no text a person reads |

## What a change also touches

Tests mirror the source path under `test/`; `test/api/fixture.ts` builds a full app.

| You change… | Also |
| --- | --- |
| an API route | schemas in `src/shared/contracts/`; `describeRoute` + `jsonBody`; its scope in `src/middleware/token-scope.ts`; a new error code in `src/shared/error-codes.ts`; then `pnpm run docs:api` |
| a server field | `serverSchema` **and** its patch schema; merge keys in `src/config/patch.ts` if nested; `uis/stock/src/components/server/` and `uis/noc-console/src/lib/serverForm.ts`; `docs/SERVERS.md` |
| a panel/workspace setting | schema + patch; a new group also in `src/services/config-undo.ts`; the store (`src/config/settings.ts` or `store.ts`); the view in `src/services/state.ts`; `uis/stock/src/components/settings/settingsForm.ts` and `uis/noc-console/src/views/*SettingsView.vue` |
| a CLI command | `src/cli.ts` (`subCommands`, help text); `docs/CLI.md` and the README table; the agent skill (`src/helpers/agent-skill.ts`) if it names the command |
| an MCP tool | `MCP_TOOLS` in `src/mcp/tools.ts`; the tool list in `docs/CLI.md#mcp` |
| a workspace config file | the backup capture, restore plan, selection tree and scope ids (GOTCHAS, Data) |
| the published client (`src/client.ts`) | `scripts/build-types.mjs`, `docs/API.md` |
| a UI string | a row in `uis/stock/i18n/sheets/<key-prefix>.csv` with every language column, then `pnpm run build:locales`; noc-console is English-only and inline |

## State

Everything lives in `$HHOSTED_HOME/.hh` (default `~/.home-hosted/.hh`, mode `0700`); the layout is in
[README.md](README.md#-workspaces). The package ships no servers: never commit a config, seed entry or
path naming one.

- **`src/helpers/paths.ts` resolves `dataRoot` once, at module load**, so a test cannot redirect it by
  setting `HHOSTED_HOME` in its own body. `test/support/test-home.ts` gives each test file a throwaway
  home first. A test that sets or deletes the variable itself restores it.
- **A caller that only reads a store loads it with `{ write: false }`.** A bare `load()` seeds every
  missing file, so a command that promises to look would create `.hh`.
- **New directories under `.hh` go through `ensureStateDir()`** (`0700`), never a bare `mkdirSync`.

## Commands

```sh
pnpm dev                       # panel :6600 + stock UI dev server :6601, state in .dev-state/, account `default` / `dev`
pnpm dev --ui noc-console      # another UI; --home/--port/--ui-port override
pnpm run cli <command>         # any CLI command against .dev-state/, never ~/.home-hosted
pnpm exec vitest run <files>   # targeted tests
pnpm run check:fast            # after each change: cached lint/types/doc links + the tests your changes reach
pnpm run check                 # THE GATE, once before pushing: everything, with coverage floors
pnpm run docs:api              # rewrite docs/API_REFERENCE.md from the routes and error codes
pnpm run build                 # dist/ (CLI and client) + the stock UI
pnpm run smoke                 # BUILT panel, every route in Chromium: after any change under uis/
pnpm run verify:actions        # BUILT panel, every mutating action: after a request or response shape changes
```

- `check:fast` follows imports, so a change only a spawned CLI or a source scan sees waits for `check`.
  CI on a push also runs only what the push reaches: the full local run is what catches the rest.
- `bin/home-hosted.mjs`, `smoke` and `verify:actions` run the **last build**, not `src/`: build first.
- **The benchmark is manual, forever**: never add `bench:*` to `check`, `check:fast` or CI. Model runs
  spend credit. [BENCHMARK-PLAN.md](docs/demo/BENCHMARK-PLAN.md) describes it.
- A dev instance you start by hand stays in the **6xxx** range; the user may have a real panel on 3999.
  Tests take ports from `test/support/ports.ts`.
- Running the real Caddy engine adds a root CA to the host's trust store. Use the stubs in tests; if you
  ran it against a scratch home, remove the root it installed.

## Rules

These prevent real defects. Break one only with a reason in the commit message.

**API contract**
- ArkType at every runtime boundary, declared as `lazy(() => type(...))` with no schema call at module
  level, and `lazy` imported from `#src/shared/lazy`: the UI builds swap it to precompile the schemas. **Request schemas reject undeclared keys** (query strings included); **response schemas never
  do**, and a new response field is optional (`'x?'`): an upgraded UI may talk to an older panel and
  vice versa.
- Every failure is a `DetailedError`, rendered by `src/helpers/error.ts`. Never hand-roll an error body.
- **A patch schema is hand-written, never `.partial()`ed from its config schema**: ArkType keeps
  defaults through `.partial()`, so a derived patch overwrites stored values nobody sent. Nested groups
  merge key by key and `null` clears a key. Lists are replaced whole, so a form sends a list only when
  *it* changed it.
- **A merged schema's strictness comes from the ARGUMENT of `merge`**: write
  `extra.merge(workspaceQuerySchema)` (strict schema last), or a misspelt `?worspace=` silently runs
  against the default workspace.

**Security**
- Never expose beyond loopback without auth and a non-default password: `checkExposure()` and
  `checkProxyExposure()` are the one rule, at startup, on every settings write, and in the UI.
- "This machine" means `isLoopbackRequest()`: a loopback peer **without** forwarding headers. Never
  test the peer address alone: the panel's own proxy connects from 127.0.0.1. It is a **heuristic, not
  a guarantee**, so never describe it as one, and never build a second trust rule on it.
- A public `Host` must be declared (`control.allowedHosts`) or be a panel proxy route (`createHostGuard`).
- A credential holds scopes, optionally limited to workspaces and servers
  ([SECURITY.md](docs/SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something)). **`admin` and
  `config` can both run commands as the panel's user**: never document either as less.
- Secrets never enter a config file; secret files are 0600 and written with `writeFileAtomic`.
- A credential is scoped to its origin: a token is sent only to the host it belongs to, over https.
- A restore writes only where a config declares; symlinks are never recreated or followed out of a
  declared path; permission bits travel, setuid does not.

**Processes**
- Only free a port from a **fresh** lookup, never a pid quoted in a message, and refuse anything the
  panel supervises. Only the `kill` conflict policy may touch a process the panel cannot identify.
- Decide liveness with `runtimeLiveness`/`processLiveness` (pid + start time), never `isProcessAlive`
  alone: pids are recycled.
- An entry's async lifecycle (start, stop, probe, readiness) re-checks that the run it began is still
  current after every `await`; a stop that lands mid-start must win.
- `health`/`healthFailures`/`unhealthySince` change together (`setHealth`/`resetHealth`); readings
  that belong to a process go when it does (`endProcessReadings`).
- No per-frame syscalls: the state frame is built every second. Cache host/process reads on their own
  clock, and never call `execFileSync` from a request or frame path.
- Cross-platform is required (Linux, macOS, Windows): `readStateFile` for any hand-editable file
  (BOM/UTF-16), `resolveCommand` for `node_modules/.bin`, `shellQuote` for text a person pastes,
  `invocation()` for a command hint (it carries `--home`).

**Ownership**
- A server id is unique only inside its workspace: key everything (SSE, buffers, routes) by
  `(workspaceId, serverId)`. Reach a workspace's services through `panel.requireWorkspace(id)`.
- A core file never names a particular server, and nothing in `src/` knows a UI's markup. UIs import
  `@shared/*`, and `@server` for types only.
- Integrations live in their own projects; the panel owns general commands, API contracts and portable
  instructions.

**Readings**
- A metric or reading with no sample is **absent**, never `0`, on the scrape and in every UI. No
  series ends in `_total`. A verdict uses the threshold the person configured, carried in the frame.

**CLI**
- One refusal, one message, on stderr; `--json` prints one document on stdout or nothing. Exceptions
  (streams, a lifecycle refusal): [CLI.md](docs/CLI.md#for-scripts).
- A numeric flag is a whole decimal integer; a flag the command cannot honour is refused.
- `fail()` exits: never interpolate it.
- The CLI talks to a running panel through `/_hh` (run.json token + loopback). A command that does what
  an `/api` route does calls that route through `/_hh/api` (`src/cli/panel-api.ts`), not a copy of it.

**UIs**
- UIs move together: a change to `uis/stock`, or to a shared contract it calls at runtime, lands in
  every UI (`uis/shared` counts as all of them), and each changed UI bumps `public/ui.json` (minor for a feature, patch for a fix). The
  pre-commit hook cannot see a `src/shared`-only change: bump that by hand.
- A single on/off setting is a `ToggleSwitch`; a destructive action confirms in a `ConfirmButton`
  popover that names its cost.

## How to work here

- **Check callers before changing anything**, and say so when the impact is unclear.
- **Fix the class, not the instance**: one helper, one guard. Stay inside the task otherwise.
- **Verify before claiming.** A new behaviour has a test you saw **fail without the change**; drive the
  real thing when a stub cannot answer. Never write an identifier, hash, path or version from memory.
- **Report risk with the change**, plus what you could not verify.
- **Docs ship with the change**, in the same commit: `README.md`/`docs/` for anything a user sees, and a
  section in `.agentDocs/UPGRADING.md` for anything someone must act on.
- **Docs state facts, rules and actions, not the reasoning for them.** People and agents look things up there: put the answer
  first, under a heading that names the question, one fact per bullet. Give a reason only when it changes what the reader does.
  A question that sends an agent into `src/` or `dist/` is a gap in `docs/`, a route's `describeRoute` or the skill: fix it there.
- **Conventional commits**: changelogen derives the changelog and the version from them.
- **Concise.** A comment explains non-obvious intent in a line or two; the argument for a change goes
  in the commit message, not the code.
