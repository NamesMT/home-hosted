# Gotchas

Defects already paid for. One entry each: the rule, then the trap it avoids (file; test). Rules in `AGENTS.md` are not repeated.
The story behind an entry: `git log -S'<identifier>'`.

## Process and platform

- **Exit 0 on a write `EPIPE`, and only on that** (`status | head -1`): `treatClosedReaderAsDone()`. (`src/cli/io.ts`; `test/cli/epipe.test.ts`)
- **Tests start the CLI through the one launcher**: Windows cannot start the `tsx` shim. (`test/support/run-cli.ts`; `test/cli/cli-launcher.test.ts`)
- **Resolve a `node_modules/.bin` program with `resolveCommand`**: it takes the `.cmd` shim, never the bare POSIX script. (`src/providers/process.ts`)
- **Normalize line endings before slicing text on `'\n'`**, and throw when a boundary is missing: a checkout may be CRLF. In a pattern use `^`/`$` with `m`.
- **Keep `--startup`**: every Windows scheduled task needs elevation, the Startup folder does not. (`src/cli/service.ts`)
- **An empty port-holder list does not mean a free port**: a process with a file capability hides from `lsof` and `fuser`. (`src/services/proxy-ports.ts`)
- **Compare program basenames only while one side is bare, and keep empty argv words.** (`processArgv`, `sameWord`; `test/providers/identity.test.ts`)
- **`ENOENT` from `spawn` has three causes**: a missing `cwd`, a missing program, a pasted command line. `describeSpawnError` checks in that order. (`src/providers/nanny.ts`)
- **Keep `runtimeSchema` in step with the `Runtime` written in `src/index.ts`**: `run.json` is the daemon's identity and `down`'s credential.
- **A test child whose output is read sets `process.exitCode`**, never `process.exit`, which loses unflushed output. (`test/services/nanny.test.ts`)
- **A test reaches the machine-wide WSL temperature helper only through `HHOSTED_TEST_PROGRAMDATA`.** (`test/support/test-home.ts`)
- **`pnpm run media` needs `pnpm exec playwright install chromium`.**

## Supervision

- **The tick never awaits a stop or restart**: use `restartInBackground`, and skip entries already `stopping` or `starting`. (`src/services/supervisor.ts`; `test/services/supervisor-tick.test.ts`)
- **Start helper children with `spawnManaged`**: a bare `spawn` misses `needsShell` (a `.cmd` throws EINVAL) and the process group. (`src/services/supervisor/spawn.ts`)
- **`start()` sets `starting` before its first await, and every exit path of `stopEntry()` clears `stopping`.** (`src/services/supervisor.ts`, `src/services/supervisor/stop.ts`)
- **After an `await`, compare the run token *and* the pid before writing a sample.** (`src/services/supervisor/health.ts`; `test/services/resource-sampling.test.ts`)
- **Give every timer and `void`-ed promise a `.catch`**: an unhandled rejection ends Node.
- **An adopted process is not a `ChildProcess`**: poll its liveness, by pid. A guard that asks "did we spawn it?" skips it.
- **`reclaim` kills by the argv identity**: compare image and arguments literally, through `resolveSpawn()`. (`src/providers/identity.ts`)
- **`HHOSTED_SERVER_ID` carries no workspace**: ask "is this pid ours?" panel-wide, and name `workspace/server` in a refusal. (`src/services/panel.ts`)
- **Attribute a port holder from the walk that decided it**, not from a pid in a message. (`src/providers/proc.ts`)
- **Nanny state crosses releases**: ignore unknown keys, and never read an unsupported proof as a legacy heartbeat. (`src/providers/nanny.ts`)
- **Check the nanny and its application separately.** A missed proof blocks reattachment and replacement. (`src/services/nanny.ts`; `test/services/nanny.test.ts`)
- **Only the nanny rotates `<id>.log` while its run is alive**: the panel appends with `{ rotate: false }`. (`src/services/log-files.ts`; `test/services/log-files.test.ts`)
- **Signal the child when the configured signal is outside `NANNY_TRAPPED_SIGNALS`.** (`src/providers/nanny-sweep.ts`)
- **`stateSignature` stays `JSON.stringify(state)`**: a hand-picked one misses fields. (`src/services/panel.ts`)
- **Cache a host read on its own clock, cache only a success, and expose a `forget*()` for tests** (`windowsProgramData`, `lanAddress`). Assert on the call, not on elapsed time. (`test/services/frame-budget.test.ts`)
- **Keep ArkType out of commands that read one small file** (250 ms to load): check by hand, with a test against the schema. (`src/config/workspace-ids.ts`, `src/helpers/runtime-record.ts`; `test/cli/startup-imports.test.ts`)
- **Decide a compose stop from a fresh container listing**, never the signal or `docker stop`'s exit code. Sample the containers, not the wrapper. (`src/providers/docker.ts`)
- **The docker cache answers only for the targets it was filled for.** (`src/providers/docker.ts`; `test/providers/docker.test.ts`)
- **Only the boot catch-up may run a past occurrence of a job**, and "last ran" comes from the run ledger. (`src/services/scheduler.ts`; `test/services/scheduler.test.ts`)
- **A failed send gives back only the cooldown it armed** (`releaseCooldown`), and a state change during a cooldown is sent when it ends. (`src/services/notifications.ts`; `test/services/notifications.test.ts`)
- **A force restart resets health to `unknown`**: `pendingRestart` announces the outcome.
- **A `load` hook runs only once the entry answers**: a server that never binds its port never loads its dump.
- **A removed server takes every per-id artifact with it**: add a new per-id store to that branch. (`src/services/supervisor.ts`; `test/services/supervisor.test.ts`)
- **Do not read Windows' `MSAcpi_ThermalZoneTemperature`**: it can be a constant 20 °C. (`src/providers/wsl-temperature.ts`)

## Metrics and API

- **Read parity with a schema from its source**; a hand-written mirror drifts. (`isFrameShape`, `src/shared/live-frames.ts`; `test/shared/live-frames.test.ts`)
- **A source scan discovers its files and asserts a minimum count.** (`contractsSource`, `test/support/uis.ts`)
- **Bound a request body while reading it**: `Transfer-Encoding: chunked` has no `content-length`. `hono/body-limit` cannot wrap an srvx request. (`src/middleware/body-limit.ts`)
- **`loadAvg` is a task count, `cpuUsedPercent` a share**: never compare one with the other's threshold.
- **An SSE stream is quiet between pings**: a short probe reads that as a stall. (`src/helpers/event-stream.ts`)
- **`refused` in `/api/meta` is about the credential's kind, not its scopes.** `features` means switched on, not runnable. (`src/api/state.ts`)
- **`jsonBody(x)` and `resolver()` build `x`**: use a getter at module level, or lazy loading is lost. (`ERROR_RESPONSES`, `src/openapi.ts`)
- **`validate('json', …)` reads the body before the handler**: check a credential in middleware. (`src/api/control.ts`; `test/api/panel.test.ts`)
- **The `/openapi/ui` page renders from `spec.json` first**: a page that needs a CDN is blank offline. (`src/openapi-reference.ts`; `test/api/panel.test.ts`)

## Config

- **The save baseline moves only with the object a save patches**, or the next save overwrites a hand edit. (`assertSaveable`; `test/config`)
- **Adopt a revision only once it parsed *and* passed the schema**; the raw object and the trusted bytes move together. (`src/config/settings.ts`; `test/config/global-settings.test.ts`)
- **`reloadAll()` must not call a bare `settings.load()`**, which skips the exposure guard. It also resets the watcher's baseline, so it starts the autostart entries itself.
- **Watch the directory, not the file, and back it with a poll**: an editor saves by renaming over the target. (`src/services/config-watch.ts`)
- **Filter the migration chain by `ConfigMigration.kinds`** for an unstamped file. (`src/config/migrations.ts`; `test/config/compat.test.ts`)
- **`cookieSecure: auto` needs srvx to rewrite `url.protocol` from `x-forwarded-proto`** (`trustProxy`); only a browser shows it missing. (`src/helpers/cookies.ts`)
- **Validate a header at save** (`headerProblem`): values are Latin-1 bytes, names are case-insensitive. (`test/services/notifications.test.ts`)

## Access limits

- **An omitted `?workspace=` is the default workspace**: resolve it in the guard and check *that*. (`src/middleware/token-scope.ts`; `test/middleware/token-scopes.test.ts`)
- **Narrow a route by the data it answers, not by its query**: a panel-wide route can hold per-workspace data. (`src/api/state.ts`, `src/api/metrics.ts`, `src/api/events.ts`, `src/api/workspaces/$.routes.ts`)
- **Narrow a write that replaces a list as well as the read.** (`src/api/proxy.ts`, `src/services/state.ts`)
- **Check the limit before the lookup**, or a `404` tells which ids exist. (`src/api/events.ts`; `test/api/stream-resume.test.ts`)
- **Every credential path costs the same time for an unknown id**, with both hash algorithms: no early return, no `||` before the hash. (`src/config/secrets.ts`, `src/services/auth.ts`; `test/config/secrets.test.ts`)
- **Every path that accepts a credential has a failure budget**: each miss costs a scrypt. (`src/services/auth.ts`, `src/middleware/auth.ts`; `test/services/auth.test.ts`)
- **Compare secrets with `secretEqual`, never `!==`.** (`src/helpers/secret-compare.ts`)
- **A long-lived connection re-checks its credential with `{ slide: false }`**, or an open tab keeps a session alive.
- **Never key a security limit on the client address alone**: with `trustProxy: true` the client chooses it.
- **A download with a token is safe only while undici drops `authorization` cross-origin**: test it with two loopback servers. (`downloadToTemp`)
- **Log server args before `${VAR}` expansion**, so a secret never reaches logs, SSE or a notification.

## Proxy

- **Leave an unroutable route out of the render, never throw for it**; only a save refuses a route it adds or changes (`routeProblems`). (`src/services/proxy.ts`, `src/services/proxy-routes.ts`; `test/services/proxy.test.ts`)
- **A manual certificate is loaded by path**: its fingerprint goes in `tags`, so that new content changes the render. (`src/services/proxy-certificates/certificates.ts`; `test/services/proxy.test.ts`)
- **Parse a host, a path and an upstream only with `routeHostKey`, `canonicalRoutePath` and `upstreamTarget`**, or one route shadows another. (`src/shared/proxy-form.ts`; `test/services/proxy-config.test.ts`)
- **Name local-only hosts in the internal policy**: Caddy asks the public CA for any name no policy names. (`src/services/proxy-config.ts`; `test/services/proxy-config.test.ts`)
- **A certificate is valid only inside its window**: `validityError()` checks both ends. `serve({ tls })` throws on a mismatched pair, so `TlsStore.servable()` checks first. (`src/services/tls.ts`)

## UI

- **Watch `streamDecision(session)`, not `authRequired` or `authenticated`**: with auth off those never change.
- **A form guards live refills per block, copies detached, and writes only the fields its own guard covers.** (`uis/stock/test/settings-tls-revert.test.ts`; `uis/stock/test/settings-pages.test.ts`)
- **Hand out a new array per batch**: Vue skips a computed that is `Object.is`-equal.
- **`<input type="number">` gives a number**: a setter that calls `.trim()` drops it. (`uis/stock/test/number-field.test.ts`)
- **The panel sends a catalog key beside any text it formatted**, or a UI cannot translate it.
- **Use `Intl` for numbers, durations, relative times and plural categories, never for dates.** (`uis/stock/src/i18n/plural.ts`; `uis/stock/test/format-locale.test.ts`; `uis/stock/test/i18n-catalog.test.ts`)
- **A lazily loaded catalog never blocks the mount**: `main.ts` mounts in `finally`, and English is bundled.
- **`relativeFrom` for a future instant, `formatDuration` for a span.** (`src/shared/ui-format.ts`; `uis/stock/test/jobs-edit.test.ts`; `test/shared/ui-format.test.ts`)
- **Copy through `copyText`**: `navigator.clipboard` does not exist on a plain-`http://` LAN origin. (`uis/stock/src/lib/clipboard.ts`)
- **Check contrast on the surface a tone is painted on**, its own tint included. (`uis/stock/test/contrast.test.ts`; `uis/noc-console/test/contrast.test.ts`)
- **Show an outcome beside its control**, not at the end of a scrolling body. (`uis/noc-console/test/settings-save-feedback.test.ts`)
- **Pass the API client into a component**, never import it in the template, or it does not mount with a mocked one.
- **Every page has a heading, and every header `<select>` a label.** (`uis/noc-console/test/mobile-layout.test.ts`; `uis/noc-console/test/select-accessible-name.test.ts`)
- **A shortcut hint shows only where the shortcut works.** (`uis/noc-console/test/status-hint-keys.test.ts`)

Layout (check at a phone width; `pointer: coarse` raises icon targets to 44 px):

- The shell's `main` keeps `relative`, or an absolutely positioned child resolves against the page.
- A dialog's footer is a flex sibling of its scrolling body. A header row is `flex: none`. A scrolling pane needs `min-h-0`.
- `minmax(<fixed px>, 1fr)` cannot shrink below its floor. A label beside `flex-1` needs a floor too; `truncate` does not save it.
- A narrow table with pinned columns keeps a middle track. Every horizontal scroller carries `.scroll-hint-x`. (`uis/stock/test/mobile-layout.test.ts`; `uis/noc-console/test/mobile-layout.test.ts`)
- A list hidden below a breakpoint needs another way to choose there. (`uis/stock/test/logs-server-picker.test.ts`)
- A scroll issued during `setup` measures a page that is still growing: assert the end state. (`uis/stock/test/settings-pages.test.ts`)

## Data

- **Name a temp directory with its owner's pid and sweep it when that pid is dead**: a `finally` does not survive a kill. (`sweepStaging`, `src/services/backups/retention.ts`)
- **A restore matches an archived path only against its own workspace's declarations** (`matchTarget`), and takes paths from `BackupSources.dataRoot`.
- **Lift an archive's configs through the `migrate` chain** (`liftArchived`); build restore fixtures at an older schema too.
- **A new workspace config file is a new backup leaf and scope id**: capture, restore plan, selection tree and scope ids learn it together. (`test/services/backups.test.ts`)
- **The backup copy filter matches generated directories by exact path segment**; `.git` is kept.
- **`EPERM` from `process.kill(pid, 0)` means alive.** (`src/providers/port.ts`)
- **Check `nannyIsAlive` before signalling a pid read from a file.**
- **`remove()` refuses a workspace while a stop reports a survivor**: its state dir holds the only record.
- **Bound the log directory, not a file list**: read it with `readdir`, prune inside `rotate`, and call `pruneLogs` wherever `keep` can drop. (`src/services/log-files.ts`; `test/services/log-files.test.ts`)
- **Stream a served file**: a log can be 100 MB.

## Schemas and types

- **ArkType errors are not `Error`s**: assert `expect(x).not.toBeInstanceOf(type.errors)`. (`test/shared/contracts.test.ts`)
- **An optional property (`'x?'`) rejects an explicit `undefined`**: omit the key.
- **`onUndeclaredKey('ignore')` does not reach a nested group**: declare it there too.
- **Derive a key list from the parser that reads it** (`parseGrouped`).

## Testing and building

- **Test the call site as well as the pure function.** (`test/cli/server-action.test.ts`)
- **A test about a stream keeps stdout and stderr apart** and asserts that the other is empty.
- **Before you write a source scan, check whether mounting the component can answer it.** (`uis/noc-console/test/restart-required-chip.test.ts`)
- **In a scope test, send a body the schema refuses**, so that the guard runs and the work does not. (`test/middleware/token-scopes.test.ts`)
- **A guard over a doc or config fact reads the value from the code.** (`test/scripts/cli-commands-exist.test.ts`)
- **`supervisor`, `supervisor-health` and `supervisor-persistent` tests are slow on purpose**: they run real children. Do not stub them. (`test/services/`)
- **A probe over every route can sign itself out** at `POST /api/auth/logout`; believe a single request over the loop. (`scripts/audit-auth.mjs`)
- **Send back only the part of `Set-Cookie` before the first `;`.**
- **A legacy `.control-secrets.json` fixture uses base64 for `salt` and `hash`**, with a salt per file.
- **Run `pnpm run build` before you believe a probe**: it measures the last build.
- **About 240 MB resident is normal.** Look for a leak above 250 MB at boot, or in a growing baseline.
- **Keep every entry of `allowBuilds` in `pnpm-workspace.yaml`**, or `pnpm install` exits 1.
