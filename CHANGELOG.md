# Changelog


## v0.30.5

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.30.4...v0.30.5)

### 🚀 Enhancements

- **cli:** Add full CLI parity for DDNS (`ddns` IPv4/IPv6/dual-stack, accounts, credentials, settings, check), notifications (`notify` with `?ifDestinations=` guard and webhook header redaction), panel settings & TLS (`settings show|set|patch|tls`), workspace settings & bulk start/stop (`workspace settings`, `start-all`/`stop-all`), advanced proxy controls (`proxy settings`, `cert`, `apply`/`revert`, `retry-cert`), live host vitals (`host [--metrics]`), rotated logs (`logs --files|--file|--clear`), backup removal (`backup ls|rm`), and orphan stopping (`stop --orphan`) ([2d8007a5](https://github.com/NamesMT/home-hosted/commit/2d8007a5))
- **cli,api,mcp:** Add atomic stale-preview guards (`dryRun` / `ifPreview`) across single-server `edit`, `PATCH /api/servers/:id`, MCP `update_server`, and `bulk edit`, failing closed on older panels ([2d8007a5](https://github.com/NamesMT/home-hosted/commit/2d8007a5))
- **diagnostics:** Add one-command `hh diagnose <id> [--resources]`, `restartFields` across CLI/API/MCP/UIs, `show --sources|--compare|--check-path|--events`, and `hh activity` ([2d8007a5](https://github.com/NamesMT/home-hosted/commit/2d8007a5))
- **operations:** Add `hh discover` local panel registry, focused `status --server|--workspace|--attention|--upgrade|--verify-version`, `hh bulk start|stop|restart|maintenance|edit`, `add --template http|tcp|worker`, `hh clone`, and one-call `job log --run last-failed` in CLI & MCP ([2d8007a5](https://github.com/NamesMT/home-hosted/commit/2d8007a5))
- **mcp:** Add one-call cross-workspace filtering on `list_servers` and `list_jobs`, `runId` / `"last-failed"` support on `job_log`, and exact `changeId` reporting on `update_server` ([2d8007a5](https://github.com/NamesMT/home-hosted/commit/2d8007a5))
- **ui:** Surface `restartFields` and download-link improvements in Stock UI (`2.83.1`) and NOC Console (`1.80.1`) ([2d8007a5](https://github.com/NamesMT/home-hosted/commit/2d8007a5))

### 🩹 Fixes

- **supervisor:** Fix persistence shutdown handling when `persistent` changes on a running server, and reject non-file output paths while closing partial descriptors on Windows ([2d8007a5](https://github.com/NamesMT/home-hosted/commit/2d8007a5), [df4e5bd5](https://github.com/NamesMT/home-hosted/commit/df4e5bd5), [20117862](https://github.com/NamesMT/home-hosted/commit/20117862))
- **jobs,cli:** Prevent noisy successful retries from polluting earlier failed job logs, stop focused server lookups from hiding workspace config errors or mixing in same-named jobs, and enforce recursive flag ordering for nested subcommands ([2d8007a5](https://github.com/NamesMT/home-hosted/commit/2d8007a5))

### 📖 Documentation

- **readme,skills:** Apply breathable hybrid README quick start (server, HTTPS proxy, and expandable DDNS CLI guide), update CLI/API/DDNS docs, align CLI and DSH generated agent skills, and add manual NPU benchmark harness ([2d8007a5](https://github.com/NamesMT/home-hosted/commit/2d8007a5))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.30.4

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.30.3...v0.30.4)

### 🚀 Enhancements

- **skill:** Do common tasks in fewer steps, and point at the docs instead of the source ([ee13da49](https://github.com/NamesMT/home-hosted/commit/ee13da49))

### 🩹 Fixes

- **cli:** Say that removing a server deletes its logs and secret values ([85b1e6d0](https://github.com/NamesMT/home-hosted/commit/85b1e6d0))

### 📖 Documentation

- State facts and actions, and add how to change a server ([8d581b35](https://github.com/NamesMT/home-hosted/commit/8d581b35))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.30.3

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.30.2...v0.30.3)

### 🔥 Performance

- **skill:** Define the panel invocation once as a shell function ([3bb45bfc](https://github.com/NamesMT/home-hosted/commit/3bb45bfc))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.30.2

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.30.1...v0.30.2)

### 🚀 Enhancements

- `doctor` and `service status` recognise a panel that another panel starts ([e66a7354](https://github.com/NamesMT/home-hosted/commit/e66a7354))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.30.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.30.0...v0.30.1)

### 🩹 Fixes

- Recognise a boot entry another tool wrote for this panel ([32445a95](https://github.com/NamesMT/home-hosted/commit/32445a95))
- **backups:** Stop the off-site copy when `backup create` is interrupted just as it starts ([dd93e9c4](https://github.com/NamesMT/home-hosted/commit/dd93e9c4))
- `doctor` keeps its other checks going while Windows lists its tasks ([570d7f27](https://github.com/NamesMT/home-hosted/commit/570d7f27))

### 📖 Documentation

- **media:** Refresh the README media for v0.30.0 ([0da4bcef](https://github.com/NamesMT/home-hosted/commit/0da4bcef))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.30.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.29.0...v0.30.0)

### 🚀 Enhancements

- **proxy:** A sign-in or a network list in front of any proxied app, and an `apps` scope for who may only open apps ([dfba3ca3](https://github.com/NamesMT/home-hosted/commit/dfba3ca3))
- **servers:** Start a server on its first visit and stop it when idle ([c6f08ec3](https://github.com/NamesMT/home-hosted/commit/c6f08ec3))
- **ui:** App sign-in, the apps scope and start on first visit in both UIs ([d2e7c20e](https://github.com/NamesMT/home-hosted/commit/d2e7c20e))

### 🩹 Fixes

- **accounts,usage,ui:** A server limit covers logs and usage, usage survives a kill and a removal, and a stale alerts page saves only its own change ([b4925c64](https://github.com/NamesMT/home-hosted/commit/b4925c64))
- **proxy,auth:** Close what the review of app sign-in and waking found ([df804e71](https://github.com/NamesMT/home-hosted/commit/df804e71))
- **accounts,proxy,servers:** Close what the second review found ([641e7b71](https://github.com/NamesMT/home-hosted/commit/641e7b71))
- **proxy:** Answer a stranger's sign-in request as a path that does not exist ([020d75b9](https://github.com/NamesMT/home-hosted/commit/020d75b9))

### 📖 Documentation

- **media:** Refresh the README media for v0.29.0 ([6a0bad0d](https://github.com/NamesMT/home-hosted/commit/6a0bad0d))

### ✅ Tests

- **backups:** Wait out a pass that is still cleaning up ([9dbf55b7](https://github.com/NamesMT/home-hosted/commit/9dbf55b7))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.29.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.28.0...v0.29.0)

### 🚀 Enhancements

- **accounts:** Give an account extra scopes for a while, which then end by themselves ([aa6f00a9](https://github.com/NamesMT/home-hosted/commit/aa6f00a9))
- **config:** Keep a history of config changes, and undo one without losing the later ones ([b573a26a](https://github.com/NamesMT/home-hosted/commit/b573a26a))
- **mcp:** `config_history` and `undo_config_change`, and mask secrets in arguments and URLs ([b96eefa3](https://github.com/NamesMT/home-hosted/commit/b96eefa3))
- **logs:** Search every server's and job's log at once, with `logs --all`, the API and MCP ([2aab12d9](https://github.com/NamesMT/home-hosted/commit/2aab12d9))
- **notifications:** Tell the owner when accounts, sign-in settings or proxy routes change, or an account is used from a new network ([8bd348b0](https://github.com/NamesMT/home-hosted/commit/8bd348b0))
- **backups:** `backup test` says what an archive would not bring back ([340f3678](https://github.com/NamesMT/home-hosted/commit/340f3678))
- **mcp:** Tools for proxy routes and backups, over new one-route proxy API calls ([56e4390f](https://github.com/NamesMT/home-hosted/commit/56e4390f))
- **deploy:** `undo` steps take back a deploy that fails or does not come up ([b6d3b2dc](https://github.com/NamesMT/home-hosted/commit/b6d3b2dc))
- Two-step sign-in with an authenticator app ([f8195c16](https://github.com/NamesMT/home-hosted/commit/f8195c16))
- **backups:** Restore one server, with `backup restore --server`, the API and both UIs ([b9ea3fd2](https://github.com/NamesMT/home-hosted/commit/b9ea3fd2))
- **deploy:** Deploy a server when its repository is pushed to, with a signed webhook ([9f31def8](https://github.com/NamesMT/home-hosted/commit/9f31def8))
- **notifications:** Quiet hours, and a snooze for one server ([26290017](https://github.com/NamesMT/home-hosted/commit/26290017))
- **cli:** Add `doctor`, which says what is wrong and how to fix it ([f41bc331](https://github.com/NamesMT/home-hosted/commit/f41bc331))
- Keep 7 days of CPU and memory history per server ([ade036a2](https://github.com/NamesMT/home-hosted/commit/ade036a2))

### 🩹 Fixes

- **config:** Undo clears off-site copies, says what it leaves, and closes streams a grant opened ([3ad37e29](https://github.com/NamesMT/home-hosted/commit/3ad37e29))
- **config:** Undo a hand edit that also reordered the list one entry at a time ([b62598b4](https://github.com/NamesMT/home-hosted/commit/b62598b4))
- **ui:** Edit one deploy step without breaking another, and keep a failed deploy on its own server ([a8505f10](https://github.com/NamesMT/home-hosted/commit/a8505f10))
- Declare a secret with its value in one step, and mask what a failed deploy still showed ([a6dd6524](https://github.com/NamesMT/home-hosted/commit/a6dd6524))
- **cli:** Parallel `proxy` changes keep every route, and a pasted key is not cut to its first line ([58a3146b](https://github.com/NamesMT/home-hosted/commit/58a3146b))
- Keep the config history readable whatever a value holds, and credit `secret set --declare` to its caller ([628e2439](https://github.com/NamesMT/home-hosted/commit/628e2439))
- **cli:** Parallel `secret set` with no panel keeps every name, and the history masks more kinds of secrets ([6c616306](https://github.com/NamesMT/home-hosted/commit/6c616306))
- **config:** The history masks dotted names in text, and a URL password cut by the length limit ([6fa14a76](https://github.com/NamesMT/home-hosted/commit/6fa14a76))
- **backups:** Refuse a damaged archive instead of restoring damaged data ([fa24b7de](https://github.com/NamesMT/home-hosted/commit/fa24b7de))
- **notifications:** Name the audit log where it is ([96d46b5b](https://github.com/NamesMT/home-hosted/commit/96d46b5b))
- **ui:** Build again with the one-route proxy schemas, which could not be precompiled ([b36e2e76](https://github.com/NamesMT/home-hosted/commit/b36e2e76))
- **deploy:** Undo a bad version the panel would restart, and follow up the first review ([1e933e8b](https://github.com/NamesMT/home-hosted/commit/1e933e8b))
- Alerts, deploy undo and backup tests hold up when things go wrong ([0127000d](https://github.com/NamesMT/home-hosted/commit/0127000d))
- Findings of the two-step sign-in review ([e097f942](https://github.com/NamesMT/home-hosted/commit/e097f942))
- A changed secret stops requests already on their way ([c4447a57](https://github.com/NamesMT/home-hosted/commit/c4447a57))
- **backups,deploy:** Place one server's data by where the archive holds it; accept forms signed over their JSON ([6850da01](https://github.com/NamesMT/home-hosted/commit/6850da01))
- **notifications,cli:** Lose no alert to quiet hours, and no false alarms from `doctor` ([29b834e9](https://github.com/NamesMT/home-hosted/commit/29b834e9))
- **backups,notifications:** Pair moved folders by name, never by order, and close the last gaps in held alerts ([c30d08c8](https://github.com/NamesMT/home-hosted/commit/c30d08c8))
- Findings of the 0.29.0 review: two folders never restore into one place, no stuck deploy, no stale alert ([19ffd9f7](https://github.com/NamesMT/home-hosted/commit/19ffd9f7))

### 💅 Refactors

- **cli:** State each refusal as a statement, as the CLI's own check requires ([567584ba](https://github.com/NamesMT/home-hosted/commit/567584ba))
- **contracts:** Split core.ts by subject, with a check that no type collapses to any ([338625fd](https://github.com/NamesMT/home-hosted/commit/338625fd))
- **noc-console:** Split the global settings page into its sections ([b4fa7bdf](https://github.com/NamesMT/home-hosted/commit/b4fa7bdf))
- **cli:** Name the doctor's loaded workspace apart from the shared type ([29dabb09](https://github.com/NamesMT/home-hosted/commit/29dabb09))

### 📖 Documentation

- **api:** Generate the endpoint and error code tables from the routes, in docs/API_REFERENCE.md ([02b05c4d](https://github.com/NamesMT/home-hosted/commit/02b05c4d))
- Keep the advice about downgrading out of the upgrade notice ([3b971308](https://github.com/NamesMT/home-hosted/commit/3b971308))

### 📦 Build

- **deps:** Update vite, vue-router, knip, lucide and the other minors past the release-age gate ([27103696](https://github.com/NamesMT/home-hosted/commit/27103696))

### ✅ Tests

- Do not depend on a fast machine for the deploy wait and a new process's command line ([3910c4fa](https://github.com/NamesMT/home-hosted/commit/3910c4fa))
- Interrupt a real backup ([fc5ccef8](https://github.com/NamesMT/home-hosted/commit/fc5ccef8))
- Leave no processes or scratch folders behind ([6e12c7c7](https://github.com/NamesMT/home-hosted/commit/6e12c7c7))
- **cli:** Classify the new CLI modules in the isolation guard ([3c05fee6](https://github.com/NamesMT/home-hosted/commit/3c05fee6))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.28.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.27.1...v0.28.0)

### 🚀 Enhancements

- **deploy:** ⚠️  Withhold an entry's secretEnv from its deploy steps unless deploy.secretEnv names them ([1f840793](https://github.com/NamesMT/home-hosted/commit/1f840793))
- **cli:** Add --deploy-step to add and edit, one command line per step ([7c1155e7](https://github.com/NamesMT/home-hosted/commit/7c1155e7))
- **cli:** ⚠️  Deploy waits until the restarted server is healthy, and as long as its steps may run ([4b250cb2](https://github.com/NamesMT/home-hosted/commit/4b250cb2))
- **cli:** `proxy` lists, adds, changes and removes reverse proxy routes and switches the proxy on or off, through the panel's API ([bcd080cb](https://github.com/NamesMT/home-hosted/commit/bcd080cb))
- **cli:** `secret set --declare` adds a new secret name and stores its value in one command, and takes the name back when the value cannot be stored ([dfd9543e](https://github.com/NamesMT/home-hosted/commit/dfd9543e))
- Say that a running server keeps its old secret value and how to restart it, after a change in the CLI and both UIs ([4088c0fb](https://github.com/NamesMT/home-hosted/commit/4088c0fb))
- **deploy:** Show a failed step's command and its own last lines to whoever ran the deploy, in the CLI, the API, MCP and both UIs, with known secrets masked ([2a5c1742](https://github.com/NamesMT/home-hosted/commit/2a5c1742))

### 🩹 Fixes

- **ui:** Keep a deploy step's quoted arguments whole when the form saves, instead of splitting them on every space ([070bc564](https://github.com/NamesMT/home-hosted/commit/070bc564))
- **deploy:** Withhold a secret declared while the deploy runs, since each step reads the live config ([f94b2fdb](https://github.com/NamesMT/home-hosted/commit/f94b2fdb))
- **ui-noc-console:** Show a refused restart and a failed deploy step, which were stored but never rendered ([940b0b8d](https://github.com/NamesMT/home-hosted/commit/940b0b8d))
- **cli:** Deploy waits until an unchecked port really answers, and no longer shows log lines that can be the steps' own ([a5745be5](https://github.com/NamesMT/home-hosted/commit/a5745be5))
- **service:** Refuse to install beside a running panel, because the service exited at once and was retried every few seconds while the command said it was running ([69f58484](https://github.com/NamesMT/home-hosted/commit/69f58484))
- **ui:** Keep the server config form open when a secret is stored or removed, so the restart note is seen and other unsaved edits are kept ([3cd74218](https://github.com/NamesMT/home-hosted/commit/3cd74218))
- **cli:** `secret set` looks for the running panel again once it has the value, so it never writes files under a panel that started meanwhile ([adde3932](https://github.com/NamesMT/home-hosted/commit/adde3932))
- **cli:** `proxy edit` verifies the certificate of a new target again, instead of carrying over the old target's exception ([36804871](https://github.com/NamesMT/home-hosted/commit/36804871))
- **cli:** Never show a hidden answer on screen, not even one pasted with its newline ([8251783d](https://github.com/NamesMT/home-hosted/commit/8251783d))
- **proxy:** Add the engine's root certificate to this machine's trust store only while a local-only name is served, not for any HTTPS route ([06069b7b](https://github.com/NamesMT/home-hosted/commit/06069b7b))
- **config:** Keep deploy.secretEnv when an older UI or client saves deploy without it; an empty list clears it ([dd00aa7a](https://github.com/NamesMT/home-hosted/commit/dd00aa7a))
- **deploy:** Mask inherited and withheld secrets in a failed step's lines, and do not count lines that show nothing ([59293d85](https://github.com/NamesMT/home-hosted/commit/59293d85))

### 📖 Documentation

- **proxy:** Say that every engine update needs the setcap command again, because the permission belongs to the file it replaces ([ed844bf0](https://github.com/NamesMT/home-hosted/commit/ed844bf0))

### ✅ Tests

- **cli:** Classify the proxy command as acting on state, and check its port before returning it ([de68319e](https://github.com/NamesMT/home-hosted/commit/de68319e))
- **cli:** Give the deploy limit tests their own home before they load the commands ([70eef674](https://github.com/NamesMT/home-hosted/commit/70eef674))

#### ⚠️ Breaking Changes

- **deploy:** ⚠️  Withhold an entry's secretEnv from its deploy steps unless deploy.secretEnv names them ([1f840793](https://github.com/NamesMT/home-hosted/commit/1f840793))
- **cli:** ⚠️  Deploy waits until the restarted server is healthy, and as long as its steps may run ([4b250cb2](https://github.com/NamesMT/home-hosted/commit/4b250cb2))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.27.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.27.0...v0.27.1)

### 🔥 Performance

- **ui:** Precompile every schema, so the UIs no longer ship arktype's parser ([626c73e0](https://github.com/NamesMT/home-hosted/commit/626c73e0))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.27.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.26.0...v0.27.0)

### 🩹 Fixes

- **api:** Publish every default in the OpenAPI spec, whichever converter npm installs ([ce2e842e](https://github.com/NamesMT/home-hosted/commit/ce2e842e))

### 📦 Build

- **deps:** Upgrade to hono 5 ([c3dcf0e5](https://github.com/NamesMT/home-hosted/commit/c3dcf0e5))
- **deps:** Upgrade to arktype 3 ([450d7f39](https://github.com/NamesMT/home-hosted/commit/450d7f39))
- **deps:** Upgrade knip 6, eslint-config 10, i18n-micro 2, spreadsheet-i18n 0.4 and every minor ([05f06d1c](https://github.com/NamesMT/home-hosted/commit/05f06d1c))

### ✅ Tests

- Give a slow Windows runner time for two resource samples ([b1cff841](https://github.com/NamesMT/home-hosted/commit/b1cff841))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.26.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.25.0...v0.26.0)

### 🚀 Enhancements

- **cli:** ⚠️  Let the shared agent account install servers and publish them by default ([80edfed3](https://github.com/NamesMT/home-hosted/commit/80edfed3))

### 🩹 Fixes

- **auth:** Keep the accounts and the auth switch from a session or data restore without `admin` ([047c72a5](https://github.com/NamesMT/home-hosted/commit/047c72a5))

### 📦 Build

- **release:** List only the upgrade notes since the last breaking release ([2d06c154](https://github.com/NamesMT/home-hosted/commit/2d06c154))

### ✅ Tests

- Retry a temp folder Windows has not released yet ([cc761ba8](https://github.com/NamesMT/home-hosted/commit/cc761ba8))

#### ⚠️ Breaking Changes

- **cli:** ⚠️  Let the shared agent account install servers and publish them by default ([80edfed3](https://github.com/NamesMT/home-hosted/commit/80edfed3))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.25.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.24.9...v0.25.0)

### 🚀 Enhancements

- **cli:** Add `account shared`, one account for every agent on this machine ([357532b3](https://github.com/NamesMT/home-hosted/commit/357532b3))
- Record who asked for every change ([728e60eb](https://github.com/NamesMT/home-hosted/commit/728e60eb))
- **ui:** Show who asked, and the recent changes ([aa7c8f97](https://github.com/NamesMT/home-hosted/commit/aa7c8f97))
- **cli:** Search and filter logs, and name a workspace as <workspace>/<id> ([40c6f8a9](https://github.com/NamesMT/home-hosted/commit/40c6f8a9))
- **cli:** Print one JSON document from start, stop, restart <id> and free-port ([98011c4d](https://github.com/NamesMT/home-hosted/commit/98011c4d))
- **mcp:** Wait for readiness on start and restart, and search server logs ([6c8e3c69](https://github.com/NamesMT/home-hosted/commit/6c8e3c69))
- Warn when plain env holds something named like a secret ([6af7401a](https://github.com/NamesMT/home-hosted/commit/6af7401a))
- **mcp:** Mark process output as untrusted and strip terminal sequences ([2174d350](https://github.com/NamesMT/home-hosted/commit/2174d350))
- **panel:** Add an opt-in check for a newer release ([527dbd57](https://github.com/NamesMT/home-hosted/commit/527dbd57))
- **cli:** Show a newer release in status ([f3f6160b](https://github.com/NamesMT/home-hosted/commit/f3f6160b))
- **release:** Publish upgrade notes in the npm manifest ([d168d6ef](https://github.com/NamesMT/home-hosted/commit/d168d6ef))
- **ui:** Offer the update check and show a newer release, in both UIs ([441c507f](https://github.com/NamesMT/home-hosted/commit/441c507f))
- **notifications:** Alert when the scheduled backup fails, and when it works again ([01a3941c](https://github.com/NamesMT/home-hosted/commit/01a3941c))
- **notifications:** Alert on a certificate that nears its end unrenewed ([b7074fa1](https://github.com/NamesMT/home-hosted/commit/b7074fa1))
- **cli:** Say in `status` which servers and jobs need attention, and why ([e778a1fc](https://github.com/NamesMT/home-hosted/commit/e778a1fc))
- **cli:** List every workspace with `ls --all`, and what is wrong with each server ([963a0362](https://github.com/NamesMT/home-hosted/commit/963a0362))
- **cli:** Say who declares a port and what listens on it with `ls --port` ([de5ebe97](https://github.com/NamesMT/home-hosted/commit/de5ebe97))
- **cli:** Read `<workspace>/<id>` in `show` and `job runs`, and say which workspace has an unknown id ([5f09e166](https://github.com/NamesMT/home-hosted/commit/5f09e166))
- **cli:** Have `status` list the servers that outlived a dead panel ([4be43b6c](https://github.com/NamesMT/home-hosted/commit/4be43b6c))
- **cli:** Show a server's health, uptime and past events ([3c779a4f](https://github.com/NamesMT/home-hosted/commit/3c779a4f))
- **backups:** Encrypt scheduled backups with a stored password ([c7ecd8b7](https://github.com/NamesMT/home-hosted/commit/c7ecd8b7))
- **backups:** Copy each archive off the machine through a command ([ac128f72](https://github.com/NamesMT/home-hosted/commit/ac128f72))
- **backups:** Check the off-site copy, and show how it went ([59b05446](https://github.com/NamesMT/home-hosted/commit/59b05446))
- **notifications:** Alert when backups stop reaching the second place ([76e6a71a](https://github.com/NamesMT/home-hosted/commit/76e6a71a))
- **backups:** Send an archive off the machine again, and set the backup password from the CLI ([dfe30fba](https://github.com/NamesMT/home-hosted/commit/dfe30fba))
- **cli:** ⚠️  Remove the leftover `token` command: accounts replaced it ([c4f10496](https://github.com/NamesMT/home-hosted/commit/c4f10496))

### 🔥 Performance

- **cli:** Start logs, backup list, skills status and secret ls three to five times faster ([d89f3e13](https://github.com/NamesMT/home-hosted/commit/d89f3e13))

### 🩹 Fixes

- **config:** Keep account changes made by several processes at once ([5497ed32](https://github.com/NamesMT/home-hosted/commit/5497ed32))
- **cli:** Leave `-v` and `--help` after `--` to the declared command ([5ae0a51c](https://github.com/NamesMT/home-hosted/commit/5ae0a51c))
- **logs:** Keep a character split across two reads of a log file ([1d483271](https://github.com/NamesMT/home-hosted/commit/1d483271))
- **cli:** Refuse an id that is a path in logs, and an empty one in restart ([160cac21](https://github.com/NamesMT/home-hosted/commit/160cac21))
- **cli:** Name the workspace in the hints of job add and job run ([4ff11286](https://github.com/NamesMT/home-hosted/commit/4ff11286))
- **history:** Record a start with its arguments as declared, not with `${VAR}` filled in ([f0535f11](https://github.com/NamesMT/home-hosted/commit/f0535f11))
- **notifications:** Judge an automatic route by the uploaded certificate that serves it ([0462110e](https://github.com/NamesMT/home-hosted/commit/0462110e))
- Spot `*_PWD` and `SECRET_KEY_BASE`, and strip hidden characters from logs shown to agents ([fbf27db2](https://github.com/NamesMT/home-hosted/commit/fbf27db2))
- **cli:** Answer a refused id with one `--json` document on a server action, and search logs through colour codes ([20362448](https://github.com/NamesMT/home-hosted/commit/20362448))
- **audit:** Record a refused restore as refused, who ran `down`, and the CLI's other file writes ([2ec300c0](https://github.com/NamesMT/home-hosted/commit/2ec300c0))
- **backups:** Keep the off-site command to itself, and stop its copy with the process that started it ([18017853](https://github.com/NamesMT/home-hosted/commit/18017853))
- **mcp:** Strip tag characters and soft hyphens from logs shown to agents ([0015be41](https://github.com/NamesMT/home-hosted/commit/0015be41))
- **audit:** Record a restore that stopped part way as failed, and never leave out a failure ([9303ff09](https://github.com/NamesMT/home-hosted/commit/9303ff09))
- **backups:** Stop waiting for an orphaned copy once its time is up ([16f5e354](https://github.com/NamesMT/home-hosted/commit/16f5e354))
- **logs:** Keep following a log through its rotation without losing lines ([a2f2d8b9](https://github.com/NamesMT/home-hosted/commit/a2f2d8b9))
- **api:** Keep the temperature command and the backup policy from accounts limited to a workspace ([c74328b8](https://github.com/NamesMT/home-hosted/commit/c74328b8))
- **proxy:** Recognise ::ffff:127.0.0.1 as this machine when a name resolves to it ([dc3ac31b](https://github.com/NamesMT/home-hosted/commit/dc3ac31b))
- **auth:** Keep the session that changed its own secret, for every account ([9708ba39](https://github.com/NamesMT/home-hosted/commit/9708ba39))
- **backups:** Treat a name starting with two dots as an ordinary folder ([c48cbcf9](https://github.com/NamesMT/home-hosted/commit/c48cbcf9))
- **init:** Print an account command the project can run ([0a7664e0](https://github.com/NamesMT/home-hosted/commit/0a7664e0))
- **ui:** Drop slow answers for a job, run or workspace no longer shown ([ec14d907](https://github.com/NamesMT/home-hosted/commit/ec14d907))
- **deploy:** Keep deploying when the process being replaced crashes ([57c35b10](https://github.com/NamesMT/home-hosted/commit/57c35b10))
- **tls:** Answer the address the listener will really serve after a certificate change ([2f0bffb4](https://github.com/NamesMT/home-hosted/commit/2f0bffb4))
- **client:** Start the reconnect delay over after a connection that delivered frames ([689b9e79](https://github.com/NamesMT/home-hosted/commit/689b9e79))
- **api:** Name the route list when a limited account asks for a route that does not exist ([eb53b73a](https://github.com/NamesMT/home-hosted/commit/eb53b73a))
- **token:** Make `token create` work beside an account, and keep every token on upgrade ([0e1a56cf](https://github.com/NamesMT/home-hosted/commit/0e1a56cf))
- **build:** Start the build tools without a .cmd shim, which Windows refuses ([9fe4af7c](https://github.com/NamesMT/home-hosted/commit/9fe4af7c))
- **secret:** Answer --json with one document ([fdf70cc2](https://github.com/NamesMT/home-hosted/commit/fdf70cc2))
- **deploy:** Record an offline deploy in the audit log ([4b1630f4](https://github.com/NamesMT/home-hosted/commit/4b1630f4))
- **service:** Ask the system manager about --system, and say when this is a container ([bdeb6bf5](https://github.com/NamesMT/home-hosted/commit/bdeb6bf5))
- **cli:** Refuse a prompt whose input ended, and keep every field when a job moves ([9047c36e](https://github.com/NamesMT/home-hosted/commit/9047c36e))
- **cli:** Line up coloured usage columns, and correct three help lines and a file name ([1a4d72c0](https://github.com/NamesMT/home-hosted/commit/1a4d72c0))
- **deploy:** Start the server again when it crashed during its deploy ([19dc0c4c](https://github.com/NamesMT/home-hosted/commit/19dc0c4c))
- **cli:** Ask for a password on stderr, never in the output ([876da1a1](https://github.com/NamesMT/home-hosted/commit/876da1a1))
- **backups:** Send every archive asked for, instead of dropping those still waiting ([3f6d8fc1](https://github.com/NamesMT/home-hosted/commit/3f6d8fc1))
- **ui:** Keep the runs of the job opened last in the console UI ([3a7bf973](https://github.com/NamesMT/home-hosted/commit/3a7bf973))
- **proxy:** Keep the panel unpublished while another certificate is retried ([442b6870](https://github.com/NamesMT/home-hosted/commit/442b6870))
- **backups:** Answer 404 for a folder named as an archive ([a56068a4](https://github.com/NamesMT/home-hosted/commit/a56068a4))
- **proxy:** Recheck the exposure rule before a start and after a failed retry ([4e2e7e37](https://github.com/NamesMT/home-hosted/commit/4e2e7e37))
- **backups:** Answer 404 for an archive name the file system refuses ([318a93ad](https://github.com/NamesMT/home-hosted/commit/318a93ad))
- **ui:** Stop rereading runs on every frame, and drop answers for a closed job ([cd99218d](https://github.com/NamesMT/home-hosted/commit/cd99218d))
- **ui:** Refresh the run list in stock when a run ends ([eefd9c5f](https://github.com/NamesMT/home-hosted/commit/eefd9c5f))
- **proxy:** Judge the configuration the engine serves, not only the saved routes ([7ddf0f5f](https://github.com/NamesMT/home-hosted/commit/7ddf0f5f))
- **proxy:** Send every configuration through one exposure check, and track what may be running ([042175ed](https://github.com/NamesMT/home-hosted/commit/042175ed))
- **backups:** Leave every first-run secret out, and ask for a session before a restore turns authentication off ([80088ff4](https://github.com/NamesMT/home-hosted/commit/80088ff4))
- **proxy:** Correct an unguarded engine after a panel restart, a lost nanny or a failed start ([e073ba5d](https://github.com/NamesMT/home-hosted/commit/e073ba5d))
- **ui:** Follow the panel when a save restarts or moves it ([6ad04199](https://github.com/NamesMT/home-hosted/commit/6ad04199))
- **proxy:** Reach and correct an engine that outlived its nanny ([0a688d57](https://github.com/NamesMT/home-hosted/commit/0a688d57))
- **ui:** Say when the panel could not move, and keep the name and page it was opened at ([9ecc585c](https://github.com/NamesMT/home-hosted/commit/9ecc585c))

### 💅 Refactors

- **cli:** Read `<workspace>/<id>` with one parser, and say in `show` who asked ([3963fdf4](https://github.com/NamesMT/home-hosted/commit/3963fdf4))
- **cli:** Follow the repository's rules for refusals and shared type names ([fcc12a62](https://github.com/NamesMT/home-hosted/commit/fcc12a62))
- **services:** Merge duplicated helpers and drop dead code and old comments ([f5b51689](https://github.com/NamesMT/home-hosted/commit/f5b51689))
- **api:** Share identity, settings-write and tool-path helpers, and drop dead code ([dd730dc9](https://github.com/NamesMT/home-hosted/commit/dd730dc9))
- **cli:** Merge duplicated helpers and drop dead code and old comments ([a1e4493e](https://github.com/NamesMT/home-hosted/commit/a1e4493e))
- **ui:** Merge duplicated helpers and drop dead code, unused styles and old comments ([b690ac9c](https://github.com/NamesMT/home-hosted/commit/b690ac9c))
- Say "account" where the texts still said "API token" ([ffc0f83d](https://github.com/NamesMT/home-hosted/commit/ffc0f83d))
- **api:** Take and restore backups through one function on both channels ([5758ddc6](https://github.com/NamesMT/home-hosted/commit/5758ddc6))
- **cli:** Open a workspace offline in one way, and refuse to deploy a removed one ([0ca93d8e](https://github.com/NamesMT/home-hosted/commit/0ca93d8e))
- **services:** Split backups, proxy and supervisor into one module per concern ([2f130346](https://github.com/NamesMT/home-hosted/commit/2f130346))
- **ui:** Keep the logic both UIs need in one place ([59fd845b](https://github.com/NamesMT/home-hosted/commit/59fd845b))
- **notifications:** Drop a method only tests used ([3697d289](https://github.com/NamesMT/home-hosted/commit/3697d289))

### 📖 Documentation

- List the shared credential in the state layout ([3f004905](https://github.com/NamesMT/home-hosted/commit/3f004905))
- **skill:** Lead with status, then searching the log ([cc11a15e](https://github.com/NamesMT/home-hosted/commit/cc11a15e))
- **upgrading:** Advise changing secrets passed as server arguments ([93812d05](https://github.com/NamesMT/home-hosted/commit/93812d05))
- **skill:** Point agents at `ls --all`, `ls --port` and `show --events` ([b9d0a471](https://github.com/NamesMT/home-hosted/commit/b9d0a471))
- **backups:** Copy archives off the machine with rclone, scp or restic ([603d2179](https://github.com/NamesMT/home-hosted/commit/603d2179))
- **upgrading:** Say how to downgrade with encrypted automatic backups ([f46bb172](https://github.com/NamesMT/home-hosted/commit/f46bb172))
- Shorten the guides and the contributor rules ([513c6d1c](https://github.com/NamesMT/home-hosted/commit/513c6d1c))
- Correct comments and one label that contradicted the code ([96067a42](https://github.com/NamesMT/home-hosted/commit/96067a42))
- Restore the state directory rule and drop a removed file ([068714e9](https://github.com/NamesMT/home-hosted/commit/068714e9))
- **upgrading:** Name the release 0.25.0, and say to replace first-run secrets ([3c946cd7](https://github.com/NamesMT/home-hosted/commit/3c946cd7))

### 🏡 Chore

- Trim scripts, workflows and lint config ([af581629](https://github.com/NamesMT/home-hosted/commit/af581629))

### ✅ Tests

- Give each run its own ports, and always remove the smoke workspace ([22692fef](https://github.com/NamesMT/home-hosted/commit/22692fef))
- **ui:** Scan the shared UI code for error texts too ([512f11ac](https://github.com/NamesMT/home-hosted/commit/512f11ac))
- **config:** Load the store by URL, so the concurrency test runs on Windows ([b3c3fb7f](https://github.com/NamesMT/home-hosted/commit/b3c3fb7f))

#### ⚠️ Breaking Changes

- **cli:** ⚠️  Remove the leftover `token` command: accounts replaced it ([c4f10496](https://github.com/NamesMT/home-hosted/commit/c4f10496))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.24.9

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.24.8...v0.24.9)

### 🚀 Enhancements

- **api:** Let agents find the routes, and say why a read was refused ([c3cf53bb](https://github.com/NamesMT/home-hosted/commit/c3cf53bb))
- **bench:** Run every task twice, and report the spread ([40ade34c](https://github.com/NamesMT/home-hosted/commit/40ade34c))

### 🔥 Performance

- Integrate lightweight nannies, runtime-aware spawning, and five supervisor optimizations ([8fa4e711](https://github.com/NamesMT/home-hosted/commit/8fa4e711))
- **nanny:** Replace periodic state writes with on-demand identity checks ([78e6991e](https://github.com/NamesMT/home-hosted/commit/78e6991e))
- **cli:** Launch directly and streamline authenticated panel requests ([9d61bf0a](https://github.com/NamesMT/home-hosted/commit/9d61bf0a))

### 🩹 Fixes

- **test:** Drop the test that read the gitignored run output ([842d24a0](https://github.com/NamesMT/home-hosted/commit/842d24a0))
- Rotation, spec order and benchmark evidence from an external review ([51ef22e4](https://github.com/NamesMT/home-hosted/commit/51ef22e4))
- **bench:** Grade a correct answer via a detour as fractional, not zero ([d6f54ff8](https://github.com/NamesMT/home-hosted/commit/d6f54ff8))
- **bench:** Separate panel reachability from channel evidence ([708ec370](https://github.com/NamesMT/home-hosted/commit/708ec370))
- **api:** Isolate Scalar layout and keep local control routes private in OpenAPI ([c110660a](https://github.com/NamesMT/home-hosted/commit/c110660a))
- **cli:** Guard panel shutdown and trim read-only startup ([9545b78b](https://github.com/NamesMT/home-hosted/commit/9545b78b))
- **cli:** Recover truncated runtime locks after interrupted writes ([18b80834](https://github.com/NamesMT/home-hosted/commit/18b80834))

### 📖 Documentation

- **bench:** Publish the measured matrix and the route index ([d5c24aee](https://github.com/NamesMT/home-hosted/commit/d5c24aee))
- **bench:** Publish the single-run channel-evidence matrix ([1bd1dd41](https://github.com/NamesMT/home-hosted/commit/1bd1dd41))
- Remove stale and verbose commentary ([47e8c827](https://github.com/NamesMT/home-hosted/commit/47e8c827))

### 🏡 Chore

- **ui:** Remove unused LoginSession type ([28a28763](https://github.com/NamesMT/home-hosted/commit/28a28763))

### ✅ Tests

- Drop the sleeps, duplicate runners and a stale guard ([52b004b4](https://github.com/NamesMT/home-hosted/commit/52b004b4))
- Use 80% of the cores locally, 100% on CI ([03e2c2ba](https://github.com/NamesMT/home-hosted/commit/03e2c2ba))
- Check rotated log modes according to platform semantics ([691194f7](https://github.com/NamesMT/home-hosted/commit/691194f7))
- **cli:** Wait for the live auth policy before checking status ([871514b3](https://github.com/NamesMT/home-hosted/commit/871514b3))
- **ci:** Isolate concurrent suites and run independent release and smoke checks in parallel ([7318ae38](https://github.com/NamesMT/home-hosted/commit/7318ae38))
- **supervisor:** Isolate teardown and overlap independent lifecycle and sampling tests ([fb18f575](https://github.com/NamesMT/home-hosted/commit/fb18f575))

### 🤖 CI

- Use every vCPU, and say how many there are ([155a1aac](https://github.com/NamesMT/home-hosted/commit/155a1aac))

### ❤️ Contributors

- Trung Dang ([@NamesMT](https://github.com/NamesMT))
- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.24.8

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.24.7...v0.24.8)

### 🩹 Fixes

- **bench:** Two false negatives the matrix exposed ([b0b5e35c](https://github.com/NamesMT/home-hosted/commit/b0b5e35c))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.24.7

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.24.6...v0.24.7)

### 🚀 Enhancements

- **bench:** Grade partial work, and measure a panel reached only over HTTP ([703543ee](https://github.com/NamesMT/home-hosted/commit/703543ee))

### 📖 Documentation

- **bench:** Record the 16-arm matrix and the graded scale ([a3d03ccb](https://github.com/NamesMT/home-hosted/commit/a3d03ccb))
- **bench:** Trim the results prose ([971418c6](https://github.com/NamesMT/home-hosted/commit/971418c6))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.24.6

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.24.5...v0.24.6)

### 📖 Documentation

- **bench:** Record the typed-record sweep ([d9251f4c](https://github.com/NamesMT/home-hosted/commit/d9251f4c))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.24.5

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.24.4...v0.24.5)

### 🚀 Enhancements

- **bench:** Grade an informational task from a typed record ([e73eca94](https://github.com/NamesMT/home-hosted/commit/e73eca94))

### ✅ Tests

- **bench:** Pin replay compatibility and the record hint ([e1f4fb77](https://github.com/NamesMT/home-hosted/commit/e1f4fb77))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.24.4

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.24.3...v0.24.4)

### 🩹 Fixes

- **noc:** Keep a job edit while the panel keeps publishing state ([eb2bd9c1](https://github.com/NamesMT/home-hosted/commit/eb2bd9c1))
- **jobs:** Show the run the panel never saw end ([718cb565](https://github.com/NamesMT/home-hosted/commit/718cb565))
- **ddns:** Stop retrying a Cloudflare refusal that retrying cannot fix ([23f0c363](https://github.com/NamesMT/home-hosted/commit/23f0c363))

### 📖 Documentation

- **notify:** Say the throttling window starts fresh after a restart ([bd9f0c60](https://github.com/NamesMT/home-hosted/commit/bd9f0c60))

### ✅ Tests

- **notify:** Pin that a held state change neither blocks nor silences others ([c3afdb82](https://github.com/NamesMT/home-hosted/commit/c3afdb82))
- **ddns:** Pin that a stopped hostname is announced once, not per pass ([4111aa4a](https://github.com/NamesMT/home-hosted/commit/4111aa4a))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.24.3

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.24.2...v0.24.3)

### 🩹 Fixes

- **bench:** Reject a `where` answer that disputes its own port ([ba6cf5db](https://github.com/NamesMT/home-hosted/commit/ba6cf5db))
- **cli:** Quote a Windows path for cmd, and carry --project in hints ([74e1c8c4](https://github.com/NamesMT/home-hosted/commit/74e1c8c4))
- Match Docker's compose file order, and list --client in mcp help ([eff77327](https://github.com/NamesMT/home-hosted/commit/eff77327))
- **ui:** Keep a lifecycle value when its box is cleared, not zero ([31803dd9](https://github.com/NamesMT/home-hosted/commit/31803dd9))
- **noc:** Keep the same client-side log depth as stock ([6a626505](https://github.com/NamesMT/home-hosted/commit/6a626505))
- **panel:** Rotate the panel's own log while it runs ([b15e5e17](https://github.com/NamesMT/home-hosted/commit/b15e5e17))
- **config:** Notice a rewrite that keeps the same size and second ([db7d7c92](https://github.com/NamesMT/home-hosted/commit/db7d7c92))
- **bench:** Cancel only the negated fact, not the whole sentence ([a32af438](https://github.com/NamesMT/home-hosted/commit/a32af438))

### 📖 Documentation

- **bench:** Describe the screen's limit instead of a fix it did not get ([1488ec07](https://github.com/NamesMT/home-hosted/commit/1488ec07))
- **cli:** State the server id rule the schema enforces ([b924719e](https://github.com/NamesMT/home-hosted/commit/b924719e))
- **jobs:** Say what the spring-forward gap does to a schedule ([b40dacb8](https://github.com/NamesMT/home-hosted/commit/b40dacb8))

### ✅ Tests

- **api:** Let the test double refuse an undeclared id ([3d3d8a13](https://github.com/NamesMT/home-hosted/commit/3d3d8a13))
- **docker:** Pin the compose file order ([7859f797](https://github.com/NamesMT/home-hosted/commit/7859f797))
- **shared:** Fail when a patch field grows a default ([b09eca01](https://github.com/NamesMT/home-hosted/commit/b09eca01))
- **docs:** Guard the dev ports AGENTS.md states ([29bdc486](https://github.com/NamesMT/home-hosted/commit/29bdc486))
- **shell:** Assert the POSIX quoting shape only where it runs ([a910458c](https://github.com/NamesMT/home-hosted/commit/a910458c))
- **watch:** Poll for the external write, as its sibling already does ([1e30a0ad](https://github.com/NamesMT/home-hosted/commit/1e30a0ad))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.24.2

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.24.1...v0.24.2)

### 🩹 Fixes

- **skill:** Render the real command prefix in every example ([a2711f79](https://github.com/NamesMT/home-hosted/commit/a2711f79))
- **release:** Publish only the commit the gate tested ([de00d478](https://github.com/NamesMT/home-hosted/commit/de00d478))

### 📖 Documentation

- **bench:** Say what the results actually are ([89c47bca](https://github.com/NamesMT/home-hosted/commit/89c47bca))

### ✅ Tests

- **release:** Make the push fixture independent of the default branch ([00b8fe91](https://github.com/NamesMT/home-hosted/commit/00b8fe91))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.24.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.24.0...v0.24.1)

### 🚀 Enhancements

- **bench:** An explicit way to run against a plain-http endpoint, and what a full run showed ([8dd2ebbc](https://github.com/NamesMT/home-hosted/commit/8dd2ebbc))

### 🩹 Fixes

- Tell an agent it may not enrol itself, and mean it in the tools ([5e3cc0b9](https://github.com/NamesMT/home-hosted/commit/5e3cc0b9))
- **bench:** Every suite that installs the skill now scores 100% ([08d2062a](https://github.com/NamesMT/home-hosted/commit/08d2062a))
- **bench:** Measure the channel, and stop rewarding the wrong one ([93e6dd21](https://github.com/NamesMT/home-hosted/commit/93e6dd21))
- Make the benchmark screen answers, and let status say what access it has ([e66057ed](https://github.com/NamesMT/home-hosted/commit/e66057ed))
- Give an agent the shape of the API, and grade a detour instead of failing it ([170688d8](https://github.com/NamesMT/home-hosted/commit/170688d8))

### 📖 Documentation

- **bench:** Report the matched run, and stop a stopped port looking taken ([aa88b5f4](https://github.com/NamesMT/home-hosted/commit/aa88b5f4))
- Cut the benchmark report back to what a reader needs ([fb2055ed](https://github.com/NamesMT/home-hosted/commit/fb2055ed))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.24.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.23.3...v0.24.0)

### 🚀 Enhancements

- **auth:** ⚠️  Grant start, stop and restart on named servers, and a logs scope ([5701a631](https://github.com/NamesMT/home-hosted/commit/5701a631))
- **uis:** Set the server grant on the account form ([8ad91916](https://github.com/NamesMT/home-hosted/commit/8ad91916))
- **mcp:** A history tool, a call log, and one answer per request ([20563ec2](https://github.com/NamesMT/home-hosted/commit/20563ec2))
- **bench:** Ask general questions, isolate every task, and add a shell-only arm ([bda332ee](https://github.com/NamesMT/home-hosted/commit/bda332ee))
- **bench:** Measure the access a deployment really has, not just the bridge ([0b4a0091](https://github.com/NamesMT/home-hosted/commit/0b4a0091))
- **bench:** Teach the skill the remote case, harden the benchmark, close two grants ([67770b2c](https://github.com/NamesMT/home-hosted/commit/67770b2c))

### 🩹 Fixes

- Validate prereleases and respect restrictive umasks and container process states in tests ([0b255192](https://github.com/NamesMT/home-hosted/commit/0b255192))
- **release:** Validate notes before pushing the commit and tag atomically ([50303ab6](https://github.com/NamesMT/home-hosted/commit/50303ab6))
- **scripts:** Keep the verify:actions deploy marker out of the tree ([0f28042e](https://github.com/NamesMT/home-hosted/commit/0f28042e))
- **test:** The gate never inherits a home from the shell ([9d619735](https://github.com/NamesMT/home-hosted/commit/9d619735))
- **bench:** Make the fixture behave like a service, and read every gateway framing ([edac7ca0](https://github.com/NamesMT/home-hosted/commit/edac7ca0))
- **bench:** A blind grant was silently getting every tool ([ff78c85f](https://github.com/NamesMT/home-hosted/commit/ff78c85f))
- Close a destructive start, a silent admin grant, and a broken remote example ([71ca31b4](https://github.com/NamesMT/home-hosted/commit/71ca31b4))
- **test:** A quoting assertion that assumed a POSIX shell ([066d3767](https://github.com/NamesMT/home-hosted/commit/066d3767))
- **cli:** Say "no server" with a flag a server id can never be ([c36694ec](https://github.com/NamesMT/home-hosted/commit/c36694ec))

### 💅 Refactors

- **bench:** A suite is what to ask, a grant is what the agent may do ([3078ae0e](https://github.com/NamesMT/home-hosted/commit/3078ae0e))

### 📖 Documentation

- **readme:** Sharpen positioning from review feedback ([1e251f98](https://github.com/NamesMT/home-hosted/commit/1e251f98))
- **readme:** Rewrite the Why? section as a pain-point list ([8653eb2b](https://github.com/NamesMT/home-hosted/commit/8653eb2b))
- A five-minute agent demo, separate from the MCP setup ([52fc872f](https://github.com/NamesMT/home-hosted/commit/52fc872f))

### 🏡 Chore

- **release:** Publish MCP registry metadata with the package ([b4cb109d](https://github.com/NamesMT/home-hosted/commit/b4cb109d))

### ✅ Tests

- **bench:** A manual agent benchmark, never in the gate ([9ddd15af](https://github.com/NamesMT/home-hosted/commit/9ddd15af))
- **bench:** Run one arm against a real model, from a local command ([74c93017](https://github.com/NamesMT/home-hosted/commit/74c93017))

#### ⚠️ Breaking Changes

- **auth:** ⚠️  Grant start, stop and restart on named servers, and a logs scope ([5701a631](https://github.com/NamesMT/home-hosted/commit/5701a631))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))
- Trung Dang ([@NamesMT](https://github.com/NamesMT))
- Codex

## v0.23.3

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.23.2...v0.23.3)

### 🚀 Enhancements

- **jobs:** Save and run commands on demand without a cron schedule ([e044fc58](https://github.com/NamesMT/home-hosted/commit/e044fc58))

### ✅ Tests

- **jobs:** Check manual job submission in stock UI and resolve lint errors ([5837b096](https://github.com/NamesMT/home-hosted/commit/5837b096))

### ❤️ Contributors

- Trung Dang ([@NamesMT](https://github.com/NamesMT))

## v0.23.2

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.23.1...v0.23.2)

### 🩹 Fixes

- **ui:** Suggest the panel host’s LAN IPv4 for custom binds in both UIs ([d415ee7c](https://github.com/NamesMT/home-hosted/commit/d415ee7c))

### ❤️ Contributors

- Trung Dang ([@NamesMT](https://github.com/NamesMT))

## v0.23.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.23.0...v0.23.1)

### 🩹 Fixes

- **service:** Follow the project dependency link across pnpm upgrades ([e219a3d5](https://github.com/NamesMT/home-hosted/commit/e219a3d5))

### ✅ Tests

- **cli:** Classify the argument-only service entry resolver in isolation checks ([17384d16](https://github.com/NamesMT/home-hosted/commit/17384d16))

### ❤️ Contributors

- Trung Dang ([@NamesMT](https://github.com/NamesMT))

## v0.23.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.22.3...v0.23.0)

### 🩹 Fixes

- **ddns:** Cancel obsolete provider work and detect both address families concurrently ([a620bdd6](https://github.com/NamesMT/home-hosted/commit/a620bdd6))
- **ddns:** Persist credential cache invalidation before the next tick ([c45017a3](https://github.com/NamesMT/home-hosted/commit/c45017a3))

### 💅 Refactors

- **skills:** ⚠️  Let integrations supply their own skills directory ([96a33077](https://github.com/NamesMT/home-hosted/commit/96a33077))

### 📖 Documentation

- Teach agents to verify jobs, DNS, proxy and backup changes ([8d5dcfaa](https://github.com/NamesMT/home-hosted/commit/8d5dcfaa))

### 🏡 Chore

- Restore manual release dispatch after v0.22.3 ([deea5652](https://github.com/NamesMT/home-hosted/commit/deea5652))

#### ⚠️ Breaking Changes

- **skills:** ⚠️  Let integrations supply their own skills directory ([96a33077](https://github.com/NamesMT/home-hosted/commit/96a33077))

### ❤️ Contributors

- Trung Dang ([@NamesMT](https://github.com/NamesMT))

## v0.22.3

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.22.2...v0.22.3)

### 🩹 Fixes

- Allow custom secrets of any length on LAN and proxy routes ([dad78f80](https://github.com/NamesMT/home-hosted/commit/dad78f80))
- Retire the obsolete secret length error ([49d7cdd0](https://github.com/NamesMT/home-hosted/commit/49d7cdd0))

### 🏡 Chore

- Dispatch v0.22.3 ([92350eec](https://github.com/NamesMT/home-hosted/commit/92350eec))

### ❤️ Contributors

- Trung Dang ([@NamesMT](https://github.com/NamesMT))

## v0.22.2

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.22.1...v0.22.2)

### 🚀 Enhancements

- **mcp:** Declare, change and remove jobs; update tools keep the other env vars ([1ff87d1a](https://github.com/NamesMT/home-hosted/commit/1ff87d1a))

### 🩹 Fixes

- **cli:** Say when a started server never answered, and whether an edit needs a restart ([7bc33404](https://github.com/NamesMT/home-hosted/commit/7bc33404))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.22.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.22.0...v0.22.1)

### 🚀 Enhancements

- **cli:** Edit any field of a server or job, and manage workspaces ([a5b5c3e5](https://github.com/NamesMT/home-hosted/commit/a5b5c3e5))

### 🩹 Fixes

- **cli:** What an independent review of edit/rm and /_hh/api found ([2a90d387](https://github.com/NamesMT/home-hosted/commit/2a90d387))

### 📖 Documentation

- **readme:** Say the agent story in four lines ([8231bcf4](https://github.com/NamesMT/home-hosted/commit/8231bcf4))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.22.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.21.0...v0.22.0)

### 🚀 Enhancements

- ⚠️  Serve the panel as an MCP server, and give every agent the skill ([0483f1a4](https://github.com/NamesMT/home-hosted/commit/0483f1a4))

### ✅ Tests

- **skills:** Follow the real platform's PATH and quoting in the skillCommand tests ([42fd92d8](https://github.com/NamesMT/home-hosted/commit/42fd92d8))

#### ⚠️ Breaking Changes

- ⚠️  Serve the panel as an MCP server, and give every agent the skill ([0483f1a4](https://github.com/NamesMT/home-hosted/commit/0483f1a4))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.21.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.20.2...v0.21.0)

### 🚀 Enhancements

- **skills:** Emit an Agent Skills folder so agents can find the panel ([b194d85b](https://github.com/NamesMT/home-hosted/commit/b194d85b))
- **cli:** Add `home-hosted skills` and refresh an installed skill on upgrade ([2fe4553a](https://github.com/NamesMT/home-hosted/commit/2fe4553a))

### 🩹 Fixes

- **skills:** Stop deleting through a symlink, and order prereleases correctly ([822d970d](https://github.com/NamesMT/home-hosted/commit/822d970d))

### 📖 Documentation

- **readme:** Give the agent story the same footing as the human one ([0158cee0](https://github.com/NamesMT/home-hosted/commit/0158cee0))

### ✅ Tests

- **skills:** Drop two assertions that only held on POSIX ([811184af](https://github.com/NamesMT/home-hosted/commit/811184af))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.20.2

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.20.1...v0.20.2)

### 🩹 Fixes

- **ui:** Polish found in a browser walk of the stock UI ([81920621](https://github.com/NamesMT/home-hosted/commit/81920621))
- **ui:** What a browser walk with a live engine turned up ([e1e71e2b](https://github.com/NamesMT/home-hosted/commit/e1e71e2b))
- **setup-temp:** Say a probe failure once ([d3140fa5](https://github.com/NamesMT/home-hosted/commit/d3140fa5))
- **ui:** Name the hidden username field the change-secret form carries ([589ad82b](https://github.com/NamesMT/home-hosted/commit/589ad82b))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.20.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.20.0...v0.20.1)

### 🚀 Enhancements

- **ui-switch:** Install from any URL the person gives, http included ([893f4537](https://github.com/NamesMT/home-hosted/commit/893f4537))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.20.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.13.1...v0.20.0)

### 🚀 Enhancements

- **cli:** `service install ([uninstall](https://github.com/NamesMT/home-hosted/commit/uninstall))
- **cli:** `add` and `ls` declare and list servers without hand-editing JSON ([9824441a](https://github.com/NamesMT/home-hosted/commit/9824441a))
- **api:** One catalogue of every error code, with the two collisions fixed ([3d32e9af](https://github.com/NamesMT/home-hosted/commit/3d32e9af))
- **openapi:** ⚠️  A spec a code generator can actually generate from ([46b350ac](https://github.com/NamesMT/home-hosted/commit/46b350ac))
- **servers:** A create says now that the entry cannot start, and names the real field ([571c9c27](https://github.com/NamesMT/home-hosted/commit/571c9c27))
- **servers:** ⚠️  The server view says when a config change needs a restart ([f797cab9](https://github.com/NamesMT/home-hosted/commit/f797cab9))
- **api:** ⚠️  A stream resumes from where it left off instead of refetching ([01606a79](https://github.com/NamesMT/home-hosted/commit/01606a79))
- **client:** `events({ reconnect: true })` resumes instead of ending ([5107af19](https://github.com/NamesMT/home-hosted/commit/5107af19))
- **api:** `GET /api/meta` answers what a client otherwise probes for one by one ([5cc24d74](https://github.com/NamesMT/home-hosted/commit/5cc24d74))
- **uis:** A control for the upstream certificate opt-out, in both UIs ([dc806d8e](https://github.com/NamesMT/home-hosted/commit/dc806d8e))
- **uis:** The DNS account picker names the zones it will answer for ([49d76a96](https://github.com/NamesMT/home-hosted/commit/49d76a96))
- **uis:** Say why a host reading is missing — platform limit, or a held-back sample ([962bd443](https://github.com/NamesMT/home-hosted/commit/962bd443))
- **uis:** First-run wording, the exposure bar, and what a refusal means to do ([308e1451](https://github.com/NamesMT/home-hosted/commit/308e1451))
- **uis:** A "restart to apply" badge, and a save that says so ([373f3496](https://github.com/NamesMT/home-hosted/commit/373f3496))
- **uis:** A reconnecting stream resumes instead of replaying from the snapshot ([ab2106f9](https://github.com/NamesMT/home-hosted/commit/ab2106f9))
- **servers:** Per-server secret environment, kept out of the config ([08768e75](https://github.com/NamesMT/home-hosted/commit/08768e75))
- **uis:** A secret environment block that can never show a value ([a7d226df](https://github.com/NamesMT/home-hosted/commit/a7d226df))
- **cli:** `import pm2` and `import compose`, plan first, write on consent ([95ce12a6](https://github.com/NamesMT/home-hosted/commit/95ce12a6))
- **auth:** ⚠️  Named, scoped API tokens — and the old one migrates to `default` ([b25862eb](https://github.com/NamesMT/home-hosted/commit/b25862eb))
- **auth:** The token table in both UIs, and each route's scope in the spec ([9bebfc3b](https://github.com/NamesMT/home-hosted/commit/9bebfc3b))
- **servers:** A deploy action, and scheduled jobs ([173a7c08](https://github.com/NamesMT/home-hosted/commit/173a7c08))
- **auth:** Accounts replace the password and the API token (part 1: the model) ([377fa2c0](https://github.com/NamesMT/home-hosted/commit/377fa2c0))
- **auth:** ⚠️  Accounts replace the password and the API token (part 2: API, CLI, boot) ([7412acec](https://github.com/NamesMT/home-hosted/commit/7412acec))
- **auth:** ⚠️  Accounts replace the password and the API token (part 3: tests) ([bd3cf5bf](https://github.com/NamesMT/home-hosted/commit/bd3cf5bf))
- **auth:** ⚠️  Accounts replace the password and the API token (part 4: both UIs) ([3b95f96d](https://github.com/NamesMT/home-hosted/commit/3b95f96d))
- **jobs:** A job is its own domain — the schema and its store ([41295cf2](https://github.com/NamesMT/home-hosted/commit/41295cf2))
- **jobs:** A jobs service that runs them, and answers the exit code ([621c3a53](https://github.com/NamesMT/home-hosted/commit/621c3a53))
- **jobs:** ⚠️  `kind` leaves the server entry, and jobs get their own API ([1b58369b](https://github.com/NamesMT/home-hosted/commit/1b58369b))
- **jobs:** `home-hosted job`, and the client functions the page will use ([3956dec5](https://github.com/NamesMT/home-hosted/commit/3956dec5))
- **jobs:** A Jobs page in both UIs ([f279a81b](https://github.com/NamesMT/home-hosted/commit/f279a81b))
- **ui:** ⚠️  Set a secret's name and its value in one place ([14d255d0](https://github.com/NamesMT/home-hosted/commit/14d255d0))
- **ui:** Edit an existing job on the Jobs page ([74534d2e](https://github.com/NamesMT/home-hosted/commit/74534d2e))
- **noc-console:** Declare and edit a job, with its secret values ([38fc91f7](https://github.com/NamesMT/home-hosted/commit/38fc91f7))
- **ui:** Set a job's secret values from the Jobs sheet ([a3cf745f](https://github.com/NamesMT/home-hosted/commit/a3cf745f))
- **jobs:** A run's own output is kept, and served ([db96e0d4](https://github.com/NamesMT/home-hosted/commit/db96e0d4))
- **stock:** The backup tree names a workspace's jobs ([55ec91df](https://github.com/NamesMT/home-hosted/commit/55ec91df))
- **cli:** `job ls` says when each job is next due ([bbcca5d1](https://github.com/NamesMT/home-hosted/commit/bbcca5d1))
- **ui,cli:** A date is ISO, in the host's timezone, in all three surfaces ([a903761f](https://github.com/NamesMT/home-hosted/commit/a903761f))
- **auth:** A `proxy` scope, and the UI says which scopes a workspace limit cannot narrow ([aebbc9d6](https://github.com/NamesMT/home-hosted/commit/aebbc9d6))
- **service:** Check ownership against the unit systemd loaded, and record the boot-ladder audit ([dd90f6f6](https://github.com/NamesMT/home-hosted/commit/dd90f6f6))
- **service:** A no-administrator autostart entry on Windows ([e3a39038](https://github.com/NamesMT/home-hosted/commit/e3a39038))
- **smoke:** Drive the built panel in a real browser, on demand ([5d2097a8](https://github.com/NamesMT/home-hosted/commit/5d2097a8))
- **smoke:** See a control painted over by a CSS background, and fix what CI caught in my own test ([19d5fd64](https://github.com/NamesMT/home-hosted/commit/19d5fd64))
- **smoke:** Walk both UIs, because both ship ([223fbabe](https://github.com/NamesMT/home-hosted/commit/223fbabe))
- **smoke:** Walk every route at a phone width too, and fix what that exposed ([cf2b731b](https://github.com/NamesMT/home-hosted/commit/cf2b731b))
- **smoke:** Measure a placeholder against its own box, and open the lazy palette ([9a1f0620](https://github.com/NamesMT/home-hosted/commit/9a1f0620))
- **smoke:** Send a POST, not only a GET — the suite never exercised a write ([f3993208](https://github.com/NamesMT/home-hosted/commit/f3993208))
- **scripts:** Add `pnpm run verify:actions`, a walk of the mutating half ([d0700168](https://github.com/NamesMT/home-hosted/commit/d0700168))
- **scripts:** Add `pnpm run audit:auth`, and close last round's open question ([28051271](https://github.com/NamesMT/home-hosted/commit/28051271))
- **cli:** Account edit — change scopes, workspaces, label, or enable/disable ([897375a6](https://github.com/NamesMT/home-hosted/commit/897375a6))
- **view:** Carry a failed run's last stderr lines on the server view ([6f43c1c5](https://github.com/NamesMT/home-hosted/commit/6f43c1c5))
- **cli:** Add --secret-env, so the quick start's secret set works right after add ([f11cdf24](https://github.com/NamesMT/home-hosted/commit/f11cdf24))
- **notifications:** Name the workspace, and cancel held sends on removal ([f5ba4e37](https://github.com/NamesMT/home-hosted/commit/f5ba4e37))
- **state:** Carry the panel-wide settings path in the state frame ([30a5ed74](https://github.com/NamesMT/home-hosted/commit/30a5ed74))
- **ui:** Guard unsaved settings edits, and make the settings pages consistent ([7cadfd2e](https://github.com/NamesMT/home-hosted/commit/7cadfd2e))
- **ui:** Edit an account's label, scopes and workspace limit ([5ac43f19](https://github.com/NamesMT/home-hosted/commit/5ac43f19))
- **ui:** Server pages say why, what and where — in both UIs ([ae3b1abf](https://github.com/NamesMT/home-hosted/commit/ae3b1abf))
- **jobs:** ⚠️  Durable run history, per-job validation, async run API ([abdceeb3](https://github.com/NamesMT/home-hosted/commit/abdceeb3))
- **ui:** Live Jobs pages with run history, in both UIs ([38ce1908](https://github.com/NamesMT/home-hosted/commit/38ce1908))

### 🔥 Performance

- **state:** Cache the TLS and UI status, and serialise a frame once ([b2d2403a](https://github.com/NamesMT/home-hosted/commit/b2d2403a))
- **server:** Compress responses — the OpenAPI spec alone goes from 447 kB to 27 kB ([a24b83fa](https://github.com/NamesMT/home-hosted/commit/a24b83fa))
- **auth:** Measure what a chosen secret costs per request, and say which to use ([1616b3ea](https://github.com/NamesMT/home-hosted/commit/1616b3ea))
- **proxy:** Keep engine and certificate disk reads off the state frame ([3b1cbe7b](https://github.com/NamesMT/home-hosted/commit/3b1cbe7b))
- **supervisor:** Read only secret names in the per-frame view ([718f26a8](https://github.com/NamesMT/home-hosted/commit/718f26a8))

### 🩹 Fixes

- **supervisor:** Container readings for every live stack, and only for the run that asked ([88dceef4](https://github.com/NamesMT/home-hosted/commit/88dceef4))
- **health:** A start timeout is a full unhealthy streak, and health off means no verdict ([d1eba4de](https://github.com/NamesMT/home-hosted/commit/d1eba4de))
- **notifications:** Send the state a cooldown swallowed once its window ends ([d57ee726](https://github.com/NamesMT/home-hosted/commit/d57ee726))
- **host:** A hung mount no longer stops sampling, and no reading outlives its sample ([2f68d921](https://github.com/NamesMT/home-hosted/commit/2f68d921))
- **supervisor:** Uptime counts a reattached or adopted run, from its real start ([1638bd43](https://github.com/NamesMT/home-hosted/commit/1638bd43))
- **logs:** An unfollow drains a persistent entry's whole final burst ([04e35027](https://github.com/NamesMT/home-hosted/commit/04e35027))
- **proc:** No CPU reading from a baseline hours old, and forget exited pids ([8d0972f7](https://github.com/NamesMT/home-hosted/commit/8d0972f7))
- **logs:** One writer rotates a persistent entry's log, and a tail checks each line ([9fd00944](https://github.com/NamesMT/home-hosted/commit/9fd00944))
- **host:** Keep the stamped last sample when sampling is switched off ([d676eec7](https://github.com/NamesMT/home-hosted/commit/d676eec7))
- **settings:** Never adopt a settings.json with schema errors as the save baseline ([43c615f7](https://github.com/NamesMT/home-hosted/commit/43c615f7))
- **workspaces:** Cap new ids at 40 characters and register a workspace only once its directory exists ([8958ba38](https://github.com/NamesMT/home-hosted/commit/8958ba38))
- **config:** Scope migrations to the files they change, and check workspaces before arming a password ([85ebd53a](https://github.com/NamesMT/home-hosted/commit/85ebd53a))
- **migrate:** Plan every file, ask once, then write them all ([c41fae5e](https://github.com/NamesMT/home-hosted/commit/c41fae5e))
- **nanny:** Let the pipes drain before mirroring the child's exit ([928ca669](https://github.com/NamesMT/home-hosted/commit/928ca669))
- **nanny:** Read a nanny spec or state file that carries keys from another release ([af0509fc](https://github.com/NamesMT/home-hosted/commit/af0509fc))
- **workspaces:** Read a workspaces.json from a newer release and keep its keys ([532cc867](https://github.com/NamesMT/home-hosted/commit/532cc867))
- **up:** --print-config writes nothing on a fresh home ([3b1a9232](https://github.com/NamesMT/home-hosted/commit/3b1a9232))
- **ui:** Sweep abandoned uploads and find the site root beside __MACOSX ([5e73a60d](https://github.com/NamesMT/home-hosted/commit/5e73a60d))
- **setup-temp:** --clear deletes the shared helper only when this home runs it ([924ff09b](https://github.com/NamesMT/home-hosted/commit/924ff09b))
- **workspaces:** Refuse new work in a workspace being removed, and stop its persistent entries ([8b897b54](https://github.com/NamesMT/home-hosted/commit/8b897b54))
- **ui:** One release-asset installer that verifies the digest, refuses plain http and keeps a UI installed meanwhile ([a758292d](https://github.com/NamesMT/home-hosted/commit/a758292d))
- **proxy:** Leave an unroutable route out instead of refusing the whole table ([1c013001](https://github.com/NamesMT/home-hosted/commit/1c013001))
- **proxy:** One canonical host, path and upstream form for clash checks, render and UIs ([5096bf19](https://github.com/NamesMT/home-hosted/commit/5096bf19))
- **proxy:** Reload the engine when an uploaded pair is replaced in place ([b117a4c1](https://github.com/NamesMT/home-hosted/commit/b117a4c1))
- **proxy:** Stop a running engine when the proxy is switched off by hand or by a restore ([e630a715](https://github.com/NamesMT/home-hosted/commit/e630a715))
- **proxy:** Check where the engine download came from, and that it is still that binary ([c3837b5d](https://github.com/NamesMT/home-hosted/commit/c3837b5d))
- **proxy:** ⚠️  Verify https upstream certificates unless a route opts out ([9be26721](https://github.com/NamesMT/home-hosted/commit/9be26721))
- **proxy:** Dial the panel on the address it is bound to ([72c3c128](https://github.com/NamesMT/home-hosted/commit/72c3c128))
- **proxy:** ⚠️  An "Automatic" DNS-01 account answers only for names in its zones ([1d5b4613](https://github.com/NamesMT/home-hosted/commit/1d5b4613))
- **proxy:** Revert with the current admin endpoint, through the gates an apply passes ([8b0495cd](https://github.com/NamesMT/home-hosted/commit/8b0495cd))
- **proxy:** A certificate retry takes the whole hostname out, in Caddy's case ([b5cacd21](https://github.com/NamesMT/home-hosted/commit/b5cacd21))
- **proxy:** Retry an apply that has not succeeded yet instead of adopting it as applied ([29f76300](https://github.com/NamesMT/home-hosted/commit/29f76300))
- **proxy:** A failed start keeps the last good revision, and a broken download leaves nothing ([89a76e46](https://github.com/NamesMT/home-hosted/commit/89a76e46))
- **auth:** ⚠️  Hold exposure beyond loopback to a 12-character password ([241a9b4f](https://github.com/NamesMT/home-hosted/commit/241a9b4f))
- **cli:** Check the bind before restart stops anything, and hand back the full restart ([82dde05b](https://github.com/NamesMT/home-hosted/commit/82dde05b))
- **panel:** Rewrite run.json when the listener moves live ([525afdff](https://github.com/NamesMT/home-hosted/commit/525afdff))
- **cli:** Say when the first-run password is in use but no longer recorded ([d24d6d67](https://github.com/NamesMT/home-hosted/commit/d24d6d67))
- **cli:** Print a restore over a running entry in the text output too ([9b6c1619](https://github.com/NamesMT/home-hosted/commit/9b6c1619))
- **cli:** Keep persistent entries visible and stoppable after down ([4e5d8763](https://github.com/NamesMT/home-hosted/commit/4e5d8763))
- **cli:** Name the servers in status, the ones needing attention first ([24b2fb8f](https://github.com/NamesMT/home-hosted/commit/24b2fb8f))
- **servers:** Say what a stop left running, quote a crash, 409 a duplicate id ([b0313f9b](https://github.com/NamesMT/home-hosted/commit/b0313f9b))
- **api:** A stream with an unknown workspace or server is a 404, not silent ([6f6d3ed1](https://github.com/NamesMT/home-hosted/commit/6f6d3ed1))
- **api:** ⚠️  Query flags and counts are parsed, and an impossible value is a 400 ([30726be7](https://github.com/NamesMT/home-hosted/commit/30726be7))
- **supervisor:** A portless entry is running only once its process exists ([830d4164](https://github.com/NamesMT/home-hosted/commit/830d4164))
- **supervisor:** A bulk start and a stop record who asked for them ([05bda5ee](https://github.com/NamesMT/home-hosted/commit/05bda5ee))
- **api:** A refused lifecycle action says which refusal it was ([59f395e7](https://github.com/NamesMT/home-hosted/commit/59f395e7))
- **types:** The published declarations need no @types/node ([933242d3](https://github.com/NamesMT/home-hosted/commit/933242d3))
- **ui:** A year of caching only for a content-hashed name, and a miss is a 404 ([47fe20d5](https://github.com/NamesMT/home-hosted/commit/47fe20d5))
- **cli:** Set-token lists what a token cannot do, and points at the real port ([cffb45bb](https://github.com/NamesMT/home-hosted/commit/cffb45bb))
- **stock:** Read the session's first-run password as absent, not null ([48f2919b](https://github.com/NamesMT/home-hosted/commit/48f2919b))
- **cron:** ⚠️  A repeated wall-clock minute is one occurrence, not two ([081eed22](https://github.com/NamesMT/home-hosted/commit/081eed22))
- **deploy:** A stop ends the step in flight instead of waiting out its timeout ([0ab3f48d](https://github.com/NamesMT/home-hosted/commit/0ab3f48d))
- **deploy:** A step runs with the entry's own environment, and the docs stop overstating ([51e3e2eb](https://github.com/NamesMT/home-hosted/commit/51e3e2eb))
- **cron:** A day field that begins with a star is a wildcard, as Vixie means it ([45b679cb](https://github.com/NamesMT/home-hosted/commit/45b679cb))
- **jobs:** A run records that it started, so a restart cannot double-start it ([eb18c002](https://github.com/NamesMT/home-hosted/commit/eb18c002))
- **cron:** The schedule preview is built from the sets, not from the spelling ([6747ab47](https://github.com/NamesMT/home-hosted/commit/6747ab47))
- **cron:** A leap day seven years out is not "never" ([1608df42](https://github.com/NamesMT/home-hosted/commit/1608df42))
- **deploy:** The three ways a deploy's own records could disagree ([fd1c2b0c](https://github.com/NamesMT/home-hosted/commit/fd1c2b0c))
- **jobs:** The durable claim is written once the process exists, not before it ([74f41ed4](https://github.com/NamesMT/home-hosted/commit/74f41ed4))
- **cron:** ⚠️  A star-leading day field still filters — restoring Vixie's rule I broke ([9c2f09c2](https://github.com/NamesMT/home-hosted/commit/9c2f09c2))
- **cli:** `deploy` offline supplies the environment, and says what it cannot ([8902e1b2](https://github.com/NamesMT/home-hosted/commit/8902e1b2))
- **jobs:** The newest job-run per server survives the history cap ([32b3901f](https://github.com/NamesMT/home-hosted/commit/32b3901f))
- **noc-console:** A job's detail box stops offering settings the panel refuses ([f3fc9f29](https://github.com/NamesMT/home-hosted/commit/f3fc9f29))
- **jobs:** The due cache is a per-minute map, so two schedules both hit ([b3da4126](https://github.com/NamesMT/home-hosted/commit/b3da4126))
- **jobs:** The job-run pin is bounded, so the ceiling stays true ([bfb851e0](https://github.com/NamesMT/home-hosted/commit/bfb851e0))
- **jobs:** A leap-day job is rare, not broken ([57b0d93c](https://github.com/NamesMT/home-hosted/commit/57b0d93c))
- **uis:** Manage tokens in the table, not through a button that only knew `default` ([64a763d7](https://github.com/NamesMT/home-hosted/commit/64a763d7))
- **cli:** `--home` now decides where state goes ([f020fd1d](https://github.com/NamesMT/home-hosted/commit/f020fd1d))
- **ui:** Four real bugs the first browser pass found ([6e2c64f9](https://github.com/NamesMT/home-hosted/commit/6e2c64f9))
- **ui:** The Jobs page locked the browser renderer ([1908edbb](https://github.com/NamesMT/home-hosted/commit/1908edbb))
- **noc-console:** The same route loop, and the page class it did not have ([57e0b957](https://github.com/NamesMT/home-hosted/commit/57e0b957))
- **dev,cli:** Dev ports start at 6600, and stop naming commands that are gone ([a5864091](https://github.com/NamesMT/home-hosted/commit/a5864091))
- **cli:** The account note stopped saying "password" ([bf9f63bf](https://github.com/NamesMT/home-hosted/commit/bf9f63bf))
- **ui:** The New job sheet opened in the closed state ([b5045a76](https://github.com/NamesMT/home-hosted/commit/b5045a76))
- **noc-console:** The secret value boxes sit under the names again ([9f487d25](https://github.com/NamesMT/home-hosted/commit/9f487d25))
- **cli:** The migrate summary and the refusal name the right file ([c539e97a](https://github.com/NamesMT/home-hosted/commit/c539e97a))
- **cli,api:** `job ls` and `job run` work, and an unknown path is a 404 ([8c312000](https://github.com/NamesMT/home-hosted/commit/8c312000))
- **jobs:** A job's `secretEnv` reaches the process, and can be set at all ([8445f118](https://github.com/NamesMT/home-hosted/commit/8445f118))
- **ui:** The job create sheet's submit was permanently loading ([2ba177f3](https://github.com/NamesMT/home-hosted/commit/2ba177f3))
- **auth:** A workspace limit binds the default workspace too ([37693289](https://github.com/NamesMT/home-hosted/commit/37693289))
- **auth:** A backup archive download needs `config`, not `read` ([7bbb171b](https://github.com/NamesMT/home-hosted/commit/7bbb171b))
- **auth:** A workspace named in the path is bound by the workspace limit too ([6d43eb5b](https://github.com/NamesMT/home-hosted/commit/6d43eb5b))
- **auth:** An unknown account id costs what a wrong secret costs ([a9afd6a8](https://github.com/NamesMT/home-hosted/commit/a9afd6a8))
- **auth:** A workspace limit narrows the live feed, not just the polling routes ([358fd7f5](https://github.com/NamesMT/home-hosted/commit/358fd7f5))
- **api:** The local channel check runs before the body is parsed ([9700a1c4](https://github.com/NamesMT/home-hosted/commit/9700a1c4))
- **auth:** Drop the six scope rules whose routes no longer exist ([32ce1ca7](https://github.com/NamesMT/home-hosted/commit/32ce1ca7))
- **auth:** The archive routes cannot be narrowed, so a workspace limit refuses them ([663d5214](https://github.com/NamesMT/home-hosted/commit/663d5214))
- **jobs:** A job and a server may share an id, so they get their own secret map ([904a75f6](https://github.com/NamesMT/home-hosted/commit/904a75f6))
- **auth:** A wrong guess costs the same whichever algorithm the account stores ([ff90b5e9](https://github.com/NamesMT/home-hosted/commit/ff90b5e9))
- **auth:** A failed bearer guess is contained per address, like a failed sign-in ([582b0c66](https://github.com/NamesMT/home-hosted/commit/582b0c66))
- **auth:** The metrics scrape narrows to a limited account's workspaces ([13c59711](https://github.com/NamesMT/home-hosted/commit/13c59711))
- **api:** The temperature probe is shared, not spawned per read request ([84b09a99](https://github.com/NamesMT/home-hosted/commit/84b09a99))
- **secrets:** A removed entry or job takes its secret values with it ([92b70365](https://github.com/NamesMT/home-hosted/commit/92b70365))
- **auth:** The panel-wide snapshots narrow to a limited account's workspaces ([aac86f4a](https://github.com/NamesMT/home-hosted/commit/aac86f4a))
- **proxy:** The DNS-account picker narrows to a limited account's workspaces ([a71c0ec8](https://github.com/NamesMT/home-hosted/commit/a71c0ec8))
- **auth:** The proxy route table narrows to a limited account's workspaces ([4064fb19](https://github.com/NamesMT/home-hosted/commit/4064fb19))
- **auth:** The live feed refuses a workspace it may not watch before it looks up the id ([b8e78237](https://github.com/NamesMT/home-hosted/commit/b8e78237))
- **migrate:** A job id both files declare is refused, not silently dropped ([3f82ab91](https://github.com/NamesMT/home-hosted/commit/3f82ab91))
- **cli:** The reference lists `job`, not a `run` command that does not exist ([03bebc88](https://github.com/NamesMT/home-hosted/commit/03bebc88))
- **cli:** A group's subcommand refuses the flags it does not take ([e60c1b00](https://github.com/NamesMT/home-hosted/commit/e60c1b00))
- **cli:** `add` takes its id from before `--`, not from the command it runs ([5fae88d1](https://github.com/NamesMT/home-hosted/commit/5fae88d1))
- **cli:** `secret` reaches a job's secret environment, which JOBS.md documents ([7fd80d33](https://github.com/NamesMT/home-hosted/commit/7fd80d33))
- **noc-console:** A toggle is one control, not a tick beside a text box ([f461b31d](https://github.com/NamesMT/home-hosted/commit/f461b31d))
- **noc-console:** A row's label is set off from its id again ([c4069c13](https://github.com/NamesMT/home-hosted/commit/c4069c13))
- **noc-console:** The jobs and accounts rows keep their actions on a phone ([814c8f46](https://github.com/NamesMT/home-hosted/commit/814c8f46))
- **stock:** A wide table scrolls inside itself, not with the page ([321f756a](https://github.com/NamesMT/home-hosted/commit/321f756a))
- **stock:** The Jobs page says when a run finished, not "now" for every row ([7dd08bc7](https://github.com/NamesMT/home-hosted/commit/7dd08bc7))
- **ui:** A countdown an hour out names its hours, not 694 minutes ([8f16d610](https://github.com/NamesMT/home-hosted/commit/8f16d610))
- **noc-console:** A count of one reads "1 server", not "1 server(s)" ([aa1acdd6](https://github.com/NamesMT/home-hosted/commit/aa1acdd6))
- **noc-console:** The quiet text clears 4.5:1 instead of sitting near 2.4:1 ([7b77a3fa](https://github.com/NamesMT/home-hosted/commit/7b77a3fa))
- **stock:** The faint and status colours clear AA on the page, not only on a card ([eba81126](https://github.com/NamesMT/home-hosted/commit/eba81126))
- **ui:** A log download is offered only for a file the panel holds ([3c2a3617](https://github.com/NamesMT/home-hosted/commit/3c2a3617))
- **noc-console:** A settings save reports beside the button, not 2269 px below it ([976aaeab](https://github.com/NamesMT/home-hosted/commit/976aaeab))
- **noc-console:** The add-server form fits a 320 px dialog again ([e3bda481](https://github.com/NamesMT/home-hosted/commit/e3bda481))
- **stock:** The Logs page can pick a server below 768 px again ([bd6e445a](https://github.com/NamesMT/home-hosted/commit/bd6e445a))
- **stock:** A settings section deep link lands on its section, not 1000 px past it ([cd82679a](https://github.com/NamesMT/home-hosted/commit/cd82679a))
- **noc-console:** The keyboard help lists `g j`, the destination the rail advertises ([0196153d](https://github.com/NamesMT/home-hosted/commit/0196153d))
- **noc-console:** A page-level pane keeps its own height instead of being painted over ([bbce5b69](https://github.com/NamesMT/home-hosted/commit/bbce5b69))
- **noc-console:** The jobs table scrolls itself and caps its identity column ([0d3db5e4](https://github.com/NamesMT/home-hosted/commit/0d3db5e4))
- **stock:** A horizontally scrolling table shows that it scrolls ([9c92c5e3](https://github.com/NamesMT/home-hosted/commit/9c92c5e3))
- **stock:** A settings path is rendered, not squeezed to zero width ([20ac7c5f](https://github.com/NamesMT/home-hosted/commit/20ac7c5f))
- **stock:** A status tone is readable on its own tint ([9f0c7c57](https://github.com/NamesMT/home-hosted/commit/9f0c7c57))
- **noc-console:** Every page gets a main landmark and an h1 ([73a1ba0a](https://github.com/NamesMT/home-hosted/commit/73a1ba0a))
- **stock:** A group heading keeps its width beside an action cluster ([8a21930f](https://github.com/NamesMT/home-hosted/commit/8a21930f))
- **noc-console:** The status bar names the keys this page answers ([fac21a09](https://github.com/NamesMT/home-hosted/commit/fac21a09))
- **stock:** An archive keeps its name beside its buttons ([42eb6bdd](https://github.com/NamesMT/home-hosted/commit/42eb6bdd))
- **stock:** The accounts date follows the panel's language ([517f0e48](https://github.com/NamesMT/home-hosted/commit/517f0e48))
- **backups:** A backup carries, and restores, every workspace's jobs ([222ecca6](https://github.com/NamesMT/home-hosted/commit/222ecca6))
- **jobs:** Declaring a job no longer runs it, and a bad schedule warns once ([d2752bc8](https://github.com/NamesMT/home-hosted/commit/d2752bc8))
- **cli:** `backup list` prints the archive time in this machine's zone ([5803551a](https://github.com/NamesMT/home-hosted/commit/5803551a))
- The six things cross-platform CI found on macOS and Windows ([02f3ca58](https://github.com/NamesMT/home-hosted/commit/02f3ca58))
- **service:** Prove a unit is ours before touching it, and refuse a value a file cannot carry ([3872f63b](https://github.com/NamesMT/home-hosted/commit/3872f63b))
- **service:** The unit's account is the person, and a stale `SUDO_USER` cannot move it ([5fda6da3](https://github.com/NamesMT/home-hosted/commit/5fda6da3))
- **service:** Refuse autostart inside a container, and prove the Windows quoting ([2b1d33fc](https://github.com/NamesMT/home-hosted/commit/2b1d33fc))
- **dev:** Seed the dev login with `account create`, not the deleted `set-password` ([bf89b081](https://github.com/NamesMT/home-hosted/commit/bf89b081))
- **wsl-temperature:** A sensor that reads 0 is a privilege problem, and say so ([51bfe78d](https://github.com/NamesMT/home-hosted/commit/51bfe78d))
- **stock:** The HTTPS toggle no longer reverts itself on the next state frame ([bb09f9b2](https://github.com/NamesMT/home-hosted/commit/bb09f9b2))
- **stock:** Two UI defects a live panel showed, and drop a stale review ([6531a907](https://github.com/NamesMT/home-hosted/commit/6531a907))
- **dev:** `pnpm dev` starts from a PATH that has neither pnpm nor node ([7e8cd959](https://github.com/NamesMT/home-hosted/commit/7e8cd959))
- **noc-console:** A scroller declares its cover surface instead of assuming ink ([b1ce79f6](https://github.com/NamesMT/home-hosted/commit/b1ce79f6))
- **dev:** Say when an installed UI shadows the stock build, and stop racing the suite ([78a93644](https://github.com/NamesMT/home-hosted/commit/78a93644))
- **windows:** A console window no longer flashes every five seconds ([230570a9](https://github.com/NamesMT/home-hosted/commit/230570a9))
- **release:** The release body carries every migration, not just the matching number ([47132948](https://github.com/NamesMT/home-hosted/commit/47132948))
- **package:** Ship docs/JOBS.md, and check links against the tarball, not the tree ([dd2932e0](https://github.com/NamesMT/home-hosted/commit/dd2932e0))
- **doc-links:** Discover the in-repo docs instead of listing them ([30180be2](https://github.com/NamesMT/home-hosted/commit/30180be2))
- **package:** A consumer's install can no longer fail on dev-only tooling ([f25e79e9](https://github.com/NamesMT/home-hosted/commit/f25e79e9))
- **auth:** A refusal stops naming a command this release deleted ([4d5bdd8d](https://github.com/NamesMT/home-hosted/commit/4d5bdd8d))
- **test:** The command guard knows the pseudo-commands, and reads the docs too ([e0c6b958](https://github.com/NamesMT/home-hosted/commit/e0c6b958))
- **state:** A hand edit to the backups policy now reaches every other tab ([b415de6b](https://github.com/NamesMT/home-hosted/commit/b415de6b))
- **state:** Storing a certificate reaches every tab, with the engine off too ([0cfa3239](https://github.com/NamesMT/home-hosted/commit/0cfa3239))
- **test:** The windowsHide guard reads every source file, not a list of thirteen ([1fcad6af](https://github.com/NamesMT/home-hosted/commit/1fcad6af))
- **ui-frames:** The lenient parser knows the keep-alive frame, and a test keeps it in step ([0e6bf8f1](https://github.com/NamesMT/home-hosted/commit/0e6bf8f1))
- **noc-console:** The accounts table is wrapped, so the page stops scrolling sideways ([cb6e43c3](https://github.com/NamesMT/home-hosted/commit/cb6e43c3))
- **cli:** Refuse to start on an old Node instead of failing somewhere inside the build ([4df7aad0](https://github.com/NamesMT/home-hosted/commit/4df7aad0))
- **test:** The spec-completeness scan works on Windows, where path.relative uses backslashes ([aebf0f87](https://github.com/NamesMT/home-hosted/commit/aebf0f87))
- **test:** Use fileURLToPath, because a file URL's pathname is POSIX-shaped on Windows ([f82c8353](https://github.com/NamesMT/home-hosted/commit/f82c8353))
- **release:** A missing changelog section says what to check, not only what is absent ([7617279b](https://github.com/NamesMT/home-hosted/commit/7617279b))
- **stock:** A German or Russian page title is no longer the one that gives way ([93b8d59e](https://github.com/NamesMT/home-hosted/commit/93b8d59e))
- **stock:** Cap the search label, so the header stops being sized by the longest language ([df3ad3cb](https://github.com/NamesMT/home-hosted/commit/df3ad3cb))
- **stock:** The command palette's hint fits its own search box, in every language ([1c573d7b](https://github.com/NamesMT/home-hosted/commit/1c573d7b))
- **api:** Cap a JSON request body, so one large POST cannot make every frame 20 MB ([17759285](https://github.com/NamesMT/home-hosted/commit/17759285))
- **api:** A bodiless POST is not a 500 — the body limit cannot rewrap an srvx request ([856cc682](https://github.com/NamesMT/home-hosted/commit/856cc682))
- **api:** Refuse a chunked body, which no header sizes and the limit could not see ([8417e42d](https://github.com/NamesMT/home-hosted/commit/8417e42d))
- **api:** Catalogue and document LENGTH_REQUIRED, which two guards demanded ([d5ee8608](https://github.com/NamesMT/home-hosted/commit/d5ee8608))
- **api:** The upload routes had the same broken bodyLimit, and only looked fine ([4202fe01](https://github.com/NamesMT/home-hosted/commit/4202fe01))
- **backups:** A hook that cannot start says so, whichever path noticed ([86b998f2](https://github.com/NamesMT/home-hosted/commit/86b998f2))
- **cli:** Two commands leaked citty's own wording instead of naming their usage ([a17c7782](https://github.com/NamesMT/home-hosted/commit/a17c7782))
- **ddns:** Duckdns's KO is a rejection, not a hiccup — stop retrying it forever ([17f49d28](https://github.com/NamesMT/home-hosted/commit/17f49d28))
- **ddns:** A rejected credential is permanent for every REST provider, not just two ([02b19e51](https://github.com/NamesMT/home-hosted/commit/02b19e51))
- **dev:** `pnpm dev --help` built the UI and bound two ports instead of answering ([34c75f0d](https://github.com/NamesMT/home-hosted/commit/34c75f0d))
- **proxy:** Refuse a hostname longer than DNS allows, which nothing checked ([13b81cf8](https://github.com/NamesMT/home-hosted/commit/13b81cf8))
- **proxy:** An upstream host had no length bound either, and its error read as "missing" ([a87cee5e](https://github.com/NamesMT/home-hosted/commit/a87cee5e))
- **smoke:** Six of stock's eight routes were not routes, so the suite tested one page six times ([e525123a](https://github.com/NamesMT/home-hosted/commit/e525123a))
- **jobs:** Read jobs.config.json through readStateFile, as every other hand-editable file does ([defedfab](https://github.com/NamesMT/home-hosted/commit/defedfab))
- **state:** `.hh` was created 0755 by three bare mkdirSync calls, not the 0700 it must be ([c979683d](https://github.com/NamesMT/home-hosted/commit/c979683d))
- **cli:** A migrate dry run created the state it reported absent ([ae49a4b1](https://github.com/NamesMT/home-hosted/commit/ae49a4b1))
- **copy:** Eight command hints named the default home, not the one in use ([fdcde804](https://github.com/NamesMT/home-hosted/commit/fdcde804))
- **proxy:** A wildcard certificate claimed to cover an empty label ([13dc8bca](https://github.com/NamesMT/home-hosted/commit/13dc8bca))
- **client:** An IPv4-mapped loopback URL was refused as if it were public ([5cd77ffe](https://github.com/NamesMT/home-hosted/commit/5cd77ffe))
- **security:** ⚠️  A Host header with userinfo bypassed the DNS-rebinding guard ([b292939f](https://github.com/NamesMT/home-hosted/commit/b292939f))
- **proxy:** A route path prefix was never validated, so "app?x=1" matched /app ([c643e9b3](https://github.com/NamesMT/home-hosted/commit/c643e9b3))
- **health:** An impossible status expectation marked a working server unhealthy forever ([5cd6ef43](https://github.com/NamesMT/home-hosted/commit/5cd6ef43))
- **i18n:** Fill 30 missing plural cells, and guard the cells nothing checked ([91171e70](https://github.com/NamesMT/home-hosted/commit/91171e70))
- **deploy:** A bad step cwd was reported as a missing command ([46549dfb](https://github.com/NamesMT/home-hosted/commit/46549dfb))
- **ddns:** The Namecheap numbered Error element was never parsed, so 1017105 arrived blank ([5f56c2e6](https://github.com/NamesMT/home-hosted/commit/5f56c2e6))
- **ddns:** Porkbun's error code was never read, so a rejected key retried forever ([e9611360](https://github.com/NamesMT/home-hosted/commit/e9611360))
- **import:** A secret in a pm2 ecosystem file was copied into servers.config.json ([8ae22b65](https://github.com/NamesMT/home-hosted/commit/8ae22b65))
- **openapi:** A public operation declared both `security: []` and a token scope ([fa68970e](https://github.com/NamesMT/home-hosted/commit/fa68970e))
- **client:** A rejected form value answered with "contract mismatch" ([61842e91](https://github.com/NamesMT/home-hosted/commit/61842e91))
- **smoke:** Noc-console never passed a browser walk, and CI never ran one ([a68b5ad7](https://github.com/NamesMT/home-hosted/commit/a68b5ad7))
- **migrate:** A job move could claim success and lose the job ([4ce79976](https://github.com/NamesMT/home-hosted/commit/4ce79976))
- **api:** Three catalogued error codes nothing could ever send ([7433b09c](https://github.com/NamesMT/home-hosted/commit/7433b09c))
- **cli:** The Node floor the README promised was never checked ([997995ae](https://github.com/NamesMT/home-hosted/commit/997995ae))
- **cli:** Word the Node-floor refusal so the command-hint guards do not read it as a command ([8b735f9e](https://github.com/NamesMT/home-hosted/commit/8b735f9e))
- **cli:** Three command hints told people with `--home` to run against the wrong home ([36c4f41d](https://github.com/NamesMT/home-hosted/commit/36c4f41d))
- **config:** The job-migration refusal told people with `--home` to run against the wrong home ([d44c14a4](https://github.com/NamesMT/home-hosted/commit/d44c14a4))
- **docs:** The upgrade notes told users to run a command that no longer exists ([b0ba91e3](https://github.com/NamesMT/home-hosted/commit/b0ba91e3))
- **a11y:** Three text inputs had only a placeholder for a name ([6265f8fc](https://github.com/NamesMT/home-hosted/commit/6265f8fc))
- **a11y:** NumberField reported an error without pointing at the sentence saying why ([1bd109d0](https://github.com/NamesMT/home-hosted/commit/1bd109d0))
- **noc-console:** A deploy docblock sat above runJob, and runJob named a code that cannot arrive ([0cb23826](https://github.com/NamesMT/home-hosted/commit/0cb23826))
- **docs:** Three docblocks described a declaration they were not attached to ([4ccc9be9](https://github.com/NamesMT/home-hosted/commit/4ccc9be9))
- **docs:** Five more docblocks describing a declaration they were not attached to ([076472b4](https://github.com/NamesMT/home-hosted/commit/076472b4))
- **docs:** The last seven orphaned docblocks, and the count of what was left ([e2596dcf](https://github.com/NamesMT/home-hosted/commit/e2596dcf))
- **demo:** Check docker before starting a panel, instead of dying four steps in ([302755c2](https://github.com/NamesMT/home-hosted/commit/302755c2))
- **bin:** Forward a stop signal to the CLI, so `kill`ing the shim does not orphan the panel ([4ea003a8](https://github.com/NamesMT/home-hosted/commit/4ea003a8))
- **test:** Find the shim's child portably, not through /proc ([de215a0d](https://github.com/NamesMT/home-hosted/commit/de215a0d))
- **stock:** The raw config block scrolls sideways at phone width with no hint ([9d9e6f54](https://github.com/NamesMT/home-hosted/commit/9d9e6f54))
- **stock:** Give the seven `overflow-auto` boxes the edge hint the guard was not checking ([c1d34c38](https://github.com/NamesMT/home-hosted/commit/c1d34c38))
- **stock:** Two scrollers on the page ground were painting a panel-white cover ([554c821b](https://github.com/NamesMT/home-hosted/commit/554c821b))
- **test:** The README sample guard split on `\n` and failed on a CRLF checkout ([6f82a834](https://github.com/NamesMT/home-hosted/commit/6f82a834))
- **deps:** Clear both high advisories — hono 4.13.20, happy-dom 21.0.4 ([83fb9701](https://github.com/NamesMT/home-hosted/commit/83fb9701))
- **jobs:** Expand {dataRoot} and {home} as a server does ([34f34c10](https://github.com/NamesMT/home-hosted/commit/34f34c10))
- **build:** Write locale catalogs atomically ([02fb2fca](https://github.com/NamesMT/home-hosted/commit/02fb2fca))
- **supervisor:** Wait out forceRestartAfterMs before stopping on a spent health budget ([47a4432f](https://github.com/NamesMT/home-hosted/commit/47a4432f))
- **api:** Catalogue the eight codes the routes throw but never listed ([1112a0b8](https://github.com/NamesMT/home-hosted/commit/1112a0b8))
- **supervisor:** Never signal a recycled pid as an adopted run or an orphan ([02ed9958](https://github.com/NamesMT/home-hosted/commit/02ed9958))
- **cli:** Start waits for ready, says already running/stopped; status and up name the sign-in ([608ca466](https://github.com/NamesMT/home-hosted/commit/608ca466))
- **api:** Account writes refuse a lockout and answer the right status ([642223de](https://github.com/NamesMT/home-hosted/commit/642223de))
- **proxy:** One panel tick and one engine operation at a time ([e3f8a202](https://github.com/NamesMT/home-hosted/commit/e3f8a202))
- **api:** Keep a server entry whose stop failed ([b375139f](https://github.com/NamesMT/home-hosted/commit/b375139f))
- **panel:** Refuse to remove a workspace on any failed stop ([1353343d](https://github.com/NamesMT/home-hosted/commit/1353343d))
- **api:** Log paging no longer skips lines that share a millisecond ([9ac6493b](https://github.com/NamesMT/home-hosted/commit/9ac6493b))
- **cli:** Split account and token into subcommands; reset honours HHOSTED_SECRET; add account enable-auth ([8d675405](https://github.com/NamesMT/home-hosted/commit/8d675405))
- **cli:** Import refuses the other kind's flags, and pm2 --env reads its block ([91526aba](https://github.com/NamesMT/home-hosted/commit/91526aba))
- **api:** A limited proxy patch keeps rows it cannot own in place ([1f681059](https://github.com/NamesMT/home-hosted/commit/1f681059))
- **api:** A settings patch applies all its groups or none ([9e2eed88](https://github.com/NamesMT/home-hosted/commit/9e2eed88))
- **client:** Events({ reconnect }) stops on a permanent 4xx ([d42c9dff](https://github.com/NamesMT/home-hosted/commit/d42c9dff))
- **ddns:** A save during a pass wins, and a forced run waits its turn ([19759922](https://github.com/NamesMT/home-hosted/commit/19759922))
- **api:** An unknown destination is 404, a malformed restore body 400 ([7925066f](https://github.com/NamesMT/home-hosted/commit/7925066f))
- **supervisor:** Warn once when an entry's state file cannot be saved ([14ff58d6](https://github.com/NamesMT/home-hosted/commit/14ff58d6))
- **api:** CurrentSecret is required, and a throttled sign-in has its own code ([48a96a5e](https://github.com/NamesMT/home-hosted/commit/48a96a5e))
- **openapi:** Document what the routes refuse and answer ([ace790cf](https://github.com/NamesMT/home-hosted/commit/ace790cf))
- **cli:** Print every --json document through one printJson ([ecf41e43](https://github.com/NamesMT/home-hosted/commit/ecf41e43))
- **cli:** Help names every real flag; a typo or command help stays short ([e090e9c6](https://github.com/NamesMT/home-hosted/commit/e090e9c6))
- **backup:** Keep the archive password out of argv and URLs; plan labels say accounts ([e385ca87](https://github.com/NamesMT/home-hosted/commit/e385ca87))
- **backup:** An empty secrets collection is not a part to back up or restore ([f225dc8f](https://github.com/NamesMT/home-hosted/commit/f225dc8f))
- **ui:** Name accounts and API tokens in the backup's global-secrets entry ([a3565bf2](https://github.com/NamesMT/home-hosted/commit/a3565bf2))
- **noc-console:** Serve the Latin font subsets under the Latin ranges ([84e6dd8c](https://github.com/NamesMT/home-hosted/commit/84e6dd8c))
- **auth:** Count a sign-in as an account's last use ([c2eaf0d5](https://github.com/NamesMT/home-hosted/commit/c2eaf0d5))
- **backups:** Name every secret slice, and drop absent pre-accounts slots ([8f081919](https://github.com/NamesMT/home-hosted/commit/8f081919))
- **ui:** Say when a saved proxy config was not applied by the engine ([4557243c](https://github.com/NamesMT/home-hosted/commit/4557243c))
- **backups:** One label per secret after the rebase onto the English labels ([5dc54197](https://github.com/NamesMT/home-hosted/commit/5dc54197))
- **view:** Quote the cause of a Node crash, not its stack frames ([fd48ec0f](https://github.com/NamesMT/home-hosted/commit/fd48ec0f))
- **smoke:** Read the route name from the top bar's marked title ([0adddea9](https://github.com/NamesMT/home-hosted/commit/0adddea9))
- **noc-console:** Keep a long job command from pushing the id out of view ([5f911acd](https://github.com/NamesMT/home-hosted/commit/5f911acd))
- **build:** Map the backups directory import to backups.ts ([c3583bbe](https://github.com/NamesMT/home-hosted/commit/c3583bbe))
- **exposure:** On a home with no account, name the account to create ([8f2f5a70](https://github.com/NamesMT/home-hosted/commit/8f2f5a70))
- **jobs:** Cut a run's log at its own start and end lines, not by time ([00b4cd8c](https://github.com/NamesMT/home-hosted/commit/00b4cd8c))

### 💅 Refactors

- Drop a re-export barrel, two errorMessage wrappers and a copied id regex ([49054936](https://github.com/NamesMT/home-hosted/commit/49054936))
- **proxy:** Start() renders through render(); drop one-line forwarders ([1d2a0f5d](https://github.com/NamesMT/home-hosted/commit/1d2a0f5d))
- **proxy:** Move the engine admin transport to providers/proxy/admin.ts ([83643d56](https://github.com/NamesMT/home-hosted/commit/83643d56))
- **proxy:** Split DNS-01 grouping and save-time validation out of proxy.ts ([c687caf2](https://github.com/NamesMT/home-hosted/commit/c687caf2))
- **jobs:** The scheduler takes jobs, not a mixed server list ([9480403d](https://github.com/NamesMT/home-hosted/commit/9480403d))
- **events:** Read the guard's identity instead of resolving the credential twice ([68a2d391](https://github.com/NamesMT/home-hosted/commit/68a2d391))
- **state:** Sign the whole frame, and stop maintaining a field list ([dd190b9a](https://github.com/NamesMT/home-hosted/commit/dd190b9a))
- **events:** Drop a dead getter, and pin the property the resume docs rely on ([36a097ed](https://github.com/NamesMT/home-hosted/commit/36a097ed))
- **api:** Remove the last bodyLimit, from the one unauthenticated route ([6b326481](https://github.com/NamesMT/home-hosted/commit/6b326481))
- **ddns:** Namecheap-api carries the failure object, and reads no flag it cannot use ([3a9182d7](https://github.com/NamesMT/home-hosted/commit/3a9182d7))
- **api:** Derive the SSE event names from the frame schemas ([de06ec72](https://github.com/NamesMT/home-hosted/commit/de06ec72))
- **api:** Derive the SSE event names from the frames, without losing laziness ([7e2c2933](https://github.com/NamesMT/home-hosted/commit/7e2c2933))
- **contracts:** Remove five declarations for the token routes that became accounts ([c3493a69](https://github.com/NamesMT/home-hosted/commit/c3493a69))
- **comments:** Cron and token-scope — keep the why, drop the history ([a2670001](https://github.com/NamesMT/home-hosted/commit/a2670001))
- **comments:** Contracts — keep the why, drop the history ([c5de3a61](https://github.com/NamesMT/home-hosted/commit/c5de3a61))
- **comments:** Host-readings and metrics — keep the why, drop the history ([2f08c6df](https://github.com/NamesMT/home-hosted/commit/2f08c6df))
- **comments:** Body-limit, scheduler, backup-scope — keep the why, drop the history ([a0094419](https://github.com/NamesMT/home-hosted/commit/a0094419))
- **comments:** Migrations, events, exposure, paths, ui-format — keep the why ([56df8885](https://github.com/NamesMT/home-hosted/commit/56df8885))
- **comments:** Secrets and cli/service — keep the why, drop the history ([687c06d0](https://github.com/NamesMT/home-hosted/commit/687c06d0))
- Drop an unrendered component and ten internal-only exports ([93ff900d](https://github.com/NamesMT/home-hosted/commit/93ff900d))
- **uis:** Drop two internal-only exports and the emptied job sheet ([1aca48b0](https://github.com/NamesMT/home-hosted/commit/1aca48b0))
- **shared:** Trim twelve dead re-exports and four internal-only ones ([fdab5714](https://github.com/NamesMT/home-hosted/commit/fdab5714))
- State 33 exports as internal, and delete two functions nothing called ([1ef5ea47](https://github.com/NamesMT/home-hosted/commit/1ef5ea47))
- **config:** Move the account identity and hashing layer into accounts.ts ([5a74fc5b](https://github.com/NamesMT/home-hosted/commit/5a74fc5b))
- **shared:** Move the SSE frames out of contracts.ts, behind the same barrel ([70cdd5c5](https://github.com/NamesMT/home-hosted/commit/70cdd5c5))
- **shared:** Move the log shapes out, and widen the scans that read the barrel ([052665cc](https://github.com/NamesMT/home-hosted/commit/052665cc))
- **shared:** Move the DDNS schemas out of contracts.ts ([5f87c0fb](https://github.com/NamesMT/home-hosted/commit/5f87c0fb))
- **shared:** Move the proxy schemas out, and make the type scan recursive ([f9ac31f8](https://github.com/NamesMT/home-hosted/commit/f9ac31f8))
- **shared:** Move the account schemas into contracts/accounts.ts ([617236fc](https://github.com/NamesMT/home-hosted/commit/617236fc))
- **shared:** Move the backup and restore schemas into contracts/backups.ts ([363fe83f](https://github.com/NamesMT/home-hosted/commit/363fe83f))
- **api:** Delete the dead /_hh/servers/:id/run, and test the stop route nothing named ([ec086403](https://github.com/NamesMT/home-hosted/commit/ec086403))
- **comments:** Cut measurement narrative from three hot docblocks ([8ec29199](https://github.com/NamesMT/home-hosted/commit/8ec29199))
- **comments:** Drop investigation narrative from three docblocks ([5ef2a2a1](https://github.com/NamesMT/home-hosted/commit/5ef2a2a1))
- **comments:** Cut the measurement narrative from eighteen docblocks ([0b4301d6](https://github.com/NamesMT/home-hosted/commit/0b4301d6))
- **comments:** Drop the probe transcripts from seven more docblocks ([4d0e25f1](https://github.com/NamesMT/home-hosted/commit/4d0e25f1))
- **comments:** Trim the last two narrative docblocks ([e540e4ce](https://github.com/NamesMT/home-hosted/commit/e540e4ce))
- **comments:** Cut the measurement narrative from twenty docblocks ([aa49e924](https://github.com/NamesMT/home-hosted/commit/aa49e924))
- **comments:** State the api-client drift table once ([a944994f](https://github.com/NamesMT/home-hosted/commit/a944994f))
- **comments:** Src/shared — keep the why, drop the history ([9c2669ce](https://github.com/NamesMT/home-hosted/commit/9c2669ce))
- **comments:** Src/config — keep the why, drop the history ([c286a4fa](https://github.com/NamesMT/home-hosted/commit/c286a4fa))
- **comments:** Src/middleware — keep the why, drop the history ([ebdf8ba1](https://github.com/NamesMT/home-hosted/commit/ebdf8ba1))
- **comments:** Helpers — keep the why, drop the history ([e367fc06](https://github.com/NamesMT/home-hosted/commit/e367fc06))
- **comments:** Api — keep the why, drop the history ([76b4c992](https://github.com/NamesMT/home-hosted/commit/76b4c992))
- **comments:** Providers — keep the why, drop the history ([b88857e1](https://github.com/NamesMT/home-hosted/commit/b88857e1))
- **comments:** Cli — keep the why, drop the history ([dd7c4c6e](https://github.com/NamesMT/home-hosted/commit/dd7c4c6e))
- **comments:** Top-level src — keep the why, drop the history ([e13cb420](https://github.com/NamesMT/home-hosted/commit/e13cb420))
- **comments:** Backups — keep the why, drop the history ([28e0ab32](https://github.com/NamesMT/home-hosted/commit/28e0ab32))
- **comments:** Proxy — keep the why, drop the history ([26c6896e](https://github.com/NamesMT/home-hosted/commit/26c6896e))
- **comments:** Supervisor — keep the why, drop the history ([b6eaa152](https://github.com/NamesMT/home-hosted/commit/b6eaa152))
- **comments:** Panel, auth and exposure — keep the why, drop the history ([c8b779aa](https://github.com/NamesMT/home-hosted/commit/c8b779aa))
- **comments:** Jobs, scheduler, logs and notifications — keep the why, drop the history ([1ccd18f9](https://github.com/NamesMT/home-hosted/commit/1ccd18f9))
- Reuse terminatePids in the proxy stop; fold the deploy restart's twin branches ([9a861fea](https://github.com/NamesMT/home-hosted/commit/9a861fea))
- **api:** Resolve a route's workspace with one workspaceOf() call ([c7737ccc](https://github.com/NamesMT/home-hosted/commit/c7737ccc))
- **api:** One session-required rule, and no duplicate size pre-checks ([37772f9f](https://github.com/NamesMT/home-hosted/commit/37772f9f))
- **api:** One owner for server secrets, deploy refusals and INVALID_INPUT ([7cb67805](https://github.com/NamesMT/home-hosted/commit/7cb67805))
- **cli:** Name the loose server answer apart from the shared ServerView ([4229da4c](https://github.com/NamesMT/home-hosted/commit/4229da4c))
- **backups:** Move archive path-safety and declared-path resolution into their own modules ([f023f666](https://github.com/NamesMT/home-hosted/commit/f023f666))

### 📖 Documentation

- One term, first-run password, across the docs ([3c92f934](https://github.com/NamesMT/home-hosted/commit/3c92f934))
- **readme:** Say what a backup leaves behind and what a restart stops ([0ae1c0d9](https://github.com/NamesMT/home-hosted/commit/0ae1c0d9))
- **agents:** Upgrade notes and traps from the third audit round ([a4213852](https://github.com/NamesMT/home-hosted/commit/a4213852))
- **api:** The endpoint table lists every route, and the UI contract states its rules ([a4292e18](https://github.com/NamesMT/home-hosted/commit/a4292e18))
- **agents:** What 0.14.0 asks a person to change ([9a890b14](https://github.com/NamesMT/home-hosted/commit/9a890b14))
- **ui:** A UI resumes its stream instead of refetching state ([24b1e64f](https://github.com/NamesMT/home-hosted/commit/24b1e64f))
- The secret environment, where a person reads it ([881ff173](https://github.com/NamesMT/home-hosted/commit/881ff173))
- Deploy, scheduled jobs, and what upgrading costs ([446139fd](https://github.com/NamesMT/home-hosted/commit/446139fd))
- **cron:** The comment claimed a DST behaviour the code never had ([0554fe1a](https://github.com/NamesMT/home-hosted/commit/0554fe1a))
- Accounts, and what upgrading from a password costs ([5cc8e25c](https://github.com/NamesMT/home-hosted/commit/5cc8e25c))
- **jobs:** JOBS.md, and a `migrate` that actually does the move ([de1608e9](https://github.com/NamesMT/home-hosted/commit/de1608e9))
- **upgrading:** A job's output is no longer in the panel log ([8b8d209d](https://github.com/NamesMT/home-hosted/commit/8b8d209d))
- **security:** Config writes what runs, so config is command execution ([46d1ea51](https://github.com/NamesMT/home-hosted/commit/46d1ea51))
- **gotchas:** Four UI traps the round paid for ([e9beebb4](https://github.com/NamesMT/home-hosted/commit/e9beebb4))
- **gotchas:** Four UI traps this round paid for ([922aa38e](https://github.com/NamesMT/home-hosted/commit/922aa38e))
- **gotchas:** A breakpoint-hidden list takes the only way to choose with it ([3f1418c5](https://github.com/NamesMT/home-hosted/commit/3f1418c5))
- **gotchas:** A scroll issued before the page stops growing lands short ([08b61580](https://github.com/NamesMT/home-hosted/commit/08b61580))
- **gotchas:** A new config file is a backup leaf and a scope id ([cfa8e2d7](https://github.com/NamesMT/home-hosted/commit/cfa8e2d7))
- **security:** Say what a `read` account can see beyond counters ([5328cc7a](https://github.com/NamesMT/home-hosted/commit/5328cc7a))
- The scope list has five entries, and only `--system` needs privileges ([a137fa45](https://github.com/NamesMT/home-hosted/commit/a137fa45))
- Retire the boot-ladder audit, keeping the one lesson that outlived it ([fd3bdcac](https://github.com/NamesMT/home-hosted/commit/fd3bdcac))
- **api:** The meta example matches what the panel answers ([e0ced7f2](https://github.com/NamesMT/home-hosted/commit/e0ced7f2))
- **gotchas:** The two live-panel defects, as traps for the next reader ([05ea1514](https://github.com/NamesMT/home-hosted/commit/05ea1514))
- **upgrading:** One release, one section — the three migrations merge into 0.16.0 ([a52e5f08](https://github.com/NamesMT/home-hosted/commit/a52e5f08))
- **gotchas:** Record what the request path and the SSE fan-out actually cost ([cfb91922](https://github.com/NamesMT/home-hosted/commit/cfb91922))
- **api:** One accurate note on the body limit, in place of four that contradicted it ([870da60b](https://github.com/NamesMT/home-hosted/commit/870da60b))
- **api:** The body-limit note was half right — establish the mechanism, correct the guess ([c8f3d207](https://github.com/NamesMT/home-hosted/commit/c8f3d207))
- **gotchas:** The process-tree walk cannot tell a child from a recycled pid ([2e4c67aa](https://github.com/NamesMT/home-hosted/commit/2e4c67aa))
- **proc:** My explanation for the tree-walk flake was wrong, and the severity is lower ([ef9be0d0](https://github.com/NamesMT/home-hosted/commit/ef9be0d0))
- **releasing:** Prove the tarball runs, not only that it contains the right files ([9352f224](https://github.com/NamesMT/home-hosted/commit/9352f224))
- **gotchas:** Migrate's plan line prints before consent, and that reads as data loss ([a454f1f7](https://github.com/NamesMT/home-hosted/commit/a454f1f7))
- **notifications:** A webhook reaches any address, including on your own network ([9cc7a6a5](https://github.com/NamesMT/home-hosted/commit/9cc7a6a5))
- **gotchas:** /<id>/jobs is the Servers page — the workspace routes live under /w/ ([93b1d455](https://github.com/NamesMT/home-hosted/commit/93b1d455))
- **gotchas:** A quiet SSE stream sends nothing for 15 s, which reads as dead ([f6c35d63](https://github.com/NamesMT/home-hosted/commit/f6c35d63))
- **gotchas:** An unowned ECONNREFUSED :3000 on macOS, with what is ruled out ([88518bd0](https://github.com/NamesMT/home-hosted/commit/88518bd0))
- **gotchas:** The spec is accurate both ways, and _hh sits beside /api in it ([259d9f39](https://github.com/NamesMT/home-hosted/commit/259d9f39))
- **gotchas:** The :3000 noise printed beside a real failure, and is not one itself ([dc9a3454](https://github.com/NamesMT/home-hosted/commit/dc9a3454))
- **gotchas:** The neighbouring security predicates were probed too, and hold ([c50cda21](https://github.com/NamesMT/home-hosted/commit/c50cda21))
- **gotchas:** The rest of the schema sweep is sound, and `cwd` is meant to escape ([672b4a53](https://github.com/NamesMT/home-hosted/commit/672b4a53))
- **gotchas:** `down` refuses while a persistent entry runs, and the nanny really does outlive it ([53a46f46](https://github.com/NamesMT/home-hosted/commit/53a46f46))
- **gotchas:** The restore round-trip works, and a load waits for the port it never binds ([5a43f469](https://github.com/NamesMT/home-hosted/commit/5a43f469))
- **gotchas:** The compose import carries no environment, and that is not the pm2 leak ([ef981c77](https://github.com/NamesMT/home-hosted/commit/ef981c77))
- **gotchas:** Notification `defaults` is shadowed by any destination with its own toggles ([a876970b](https://github.com/NamesMT/home-hosted/commit/a876970b))
- **gotchas:** `features` means switched-on, not runnable — and `proxy` is not a settings-patch key ([b714d427](https://github.com/NamesMT/home-hosted/commit/b714d427))
- **gotchas:** Every proxy write needs the engine, and DNS-01 refuses before it asks for credentials ([53d794bd](https://github.com/NamesMT/home-hosted/commit/53d794bd))
- **gotchas:** The release scripts were exercised without dispatching, and they hold ([fb4498ae](https://github.com/NamesMT/home-hosted/commit/fb4498ae))
- **gotchas:** The five open audit items are all closed — record them so they stop being re-verified ([570599f5](https://github.com/NamesMT/home-hosted/commit/570599f5))
- **gotchas:** `refused` is about credential kind, not scopes — the scope refusal is in the 403 ([29a7c040](https://github.com/NamesMT/home-hosted/commit/29a7c040))
- **gotchas:** Audit the audit — my own entries hold, and the :3000 chase gets its last candidate closed ([3d821b8f](https://github.com/NamesMT/home-hosted/commit/3d821b8f))
- **gotchas:** The credential migration holds — my fixture was the thing that was wrong ([d882cbd5](https://github.com/NamesMT/home-hosted/commit/d882cbd5))
- **gotchas:** All three credential-table rows verified, and none inflates authority ([d66135ec](https://github.com/NamesMT/home-hosted/commit/d66135ec))
- **cli:** `home-hosted token` existed, worked, and was documented nowhere ([9d9bfc22](https://github.com/NamesMT/home-hosted/commit/9d9bfc22))
- **api:** Remove the route and error code the jobs migration left behind ([c51e800c](https://github.com/NamesMT/home-hosted/commit/c51e800c))
- **api:** Document the `/_hh` local channel, which was described nowhere a user can read ([94e8d749](https://github.com/NamesMT/home-hosted/commit/94e8d749))
- **api:** The client is 3.5 kB gzipped, not the ~2 KB the page claimed ([eff9b5a2](https://github.com/NamesMT/home-hosted/commit/eff9b5a2))
- **gotchas:** A command with no same-named test is usually tested under another name ([de38a26d](https://github.com/NamesMT/home-hosted/commit/de38a26d))
- **gotchas:** The upgrade notes' auth section holds, claim by claim ([47b0e5dd](https://github.com/NamesMT/home-hosted/commit/47b0e5dd))
- **gotchas:** Two ways to misread the backup commands, both my own fixtures ([05321cb8](https://github.com/NamesMT/home-hosted/commit/05321cb8))
- **review:** Record the mechanical baseline the independent review can build on ([42d161d6](https://github.com/NamesMT/home-hosted/commit/42d161d6))
- **review:** Correct the review task's browser tooling — bsk cannot work here ([7da7355a](https://github.com/NamesMT/home-hosted/commit/7da7355a))
- **review:** Walk the add-server action end to end, and record two readings of mine that were wrong ([b572d4b1](https://github.com/NamesMT/home-hosted/commit/b572d4b1))
- **review:** A panel setting saves and persists, and the probe that said otherwise ([d5917ee7](https://github.com/NamesMT/home-hosted/commit/d5917ee7))
- **review:** Switch state, error association and dialog focus all hold ([04a599df](https://github.com/NamesMT/home-hosted/commit/04a599df))
- **review:** The translations are complete, and the naive scan that says otherwise ([0f2fa1e0](https://github.com/NamesMT/home-hosted/commit/0f2fa1e0))
- **review:** The i18n guards already did what my manual sweep claimed to discover ([b14a9a87](https://github.com/NamesMT/home-hosted/commit/b14a9a87))
- **review:** Platform-premise audit finds the nanny test was the only gap ([05e74529](https://github.com/NamesMT/home-hosted/commit/05e74529))
- **review:** COMPATIBILITY.md holds, claim by claim ([9ac83427](https://github.com/NamesMT/home-hosted/commit/9ac83427))
- **architecture:** Seven path-free modules, not two ([ce3249c7](https://github.com/NamesMT/home-hosted/commit/ce3249c7))
- **gotchas:** The :3000 noise appears in every run and fails none, and five mechanisms are now ruled out ([e11213cf](https://github.com/NamesMT/home-hosted/commit/e11213cf))
- **gotchas:** A two-clause rule is usually enforced on the first clause only ([54a384b4](https://github.com/NamesMT/home-hosted/commit/54a384b4))
- **releasing:** This branch is numerically behind npm, and why that is not a problem ([8878f223](https://github.com/NamesMT/home-hosted/commit/8878f223))
- **review:** The tarball packs and the OpenAPI document validates ([ca2dd8cb](https://github.com/NamesMT/home-hosted/commit/ca2dd8cb))
- **review:** The README's quick start works, driven command for command ([91768f8a](https://github.com/NamesMT/home-hosted/commit/91768f8a))
- **gotchas:** The dead-code sweep after the token migration, measured over the whole tree ([24cd1e4f](https://github.com/NamesMT/home-hosted/commit/24cd1e4f))
- **review:** Noc-console's add-server flow works, and its args field is space-split ([cf6024b7](https://github.com/NamesMT/home-hosted/commit/cf6024b7))
- **review:** Stock's inline editor works — the last surface a route walk could not reach ([849b92a8](https://github.com/NamesMT/home-hosted/commit/849b92a8))
- **gotchas:** Npm never runs `prepare` for a consumer, so its consumer branch is unverified by installs ([921599a9](https://github.com/NamesMT/home-hosted/commit/921599a9))
- **shared:** The unpinned-module gap is in the guard, not the code — measured ([21679a94](https://github.com/NamesMT/home-hosted/commit/21679a94))
- **agents:** GOTCHAS back to one line of trap and rule per entry ([ba2dcd1a](https://github.com/NamesMT/home-hosted/commit/ba2dcd1a))
- **agents:** Drop the release review log; keep the checklist in RELEASING ([bda2aef9](https://github.com/NamesMT/home-hosted/commit/bda2aef9))
- **agents:** UPGRADING lists only what someone must do ([47e7acfb](https://github.com/NamesMT/home-hosted/commit/47e7acfb))
- **agents:** Rules without the stories ([0f1111a6](https://github.com/NamesMT/home-hosted/commit/0f1111a6))
- **agents:** The shared-type gap is closed, so state the rule instead ([b7251680](https://github.com/NamesMT/home-hosted/commit/b7251680))
- **gotchas:** Two traps from converting a source scan to a mount ([d9f4df76](https://github.com/NamesMT/home-hosted/commit/d9f4df76))
- **shared:** Move an orphaned docblock onto workspaceViewSchema ([3757e1d1](https://github.com/NamesMT/home-hosted/commit/3757e1d1))
- **gotchas:** A per-case fixture is a suite's own flake source ([3d130b07](https://github.com/NamesMT/home-hosted/commit/3d130b07))
- **agents:** Contracts.ts splits leaf-first, and why the entry groups cannot ([25103751](https://github.com/NamesMT/home-hosted/commit/25103751))
- **agents:** Measure the contracts.ts core before promising a split ([a8d2544d](https://github.com/NamesMT/home-hosted/commit/a8d2544d))
- **agents:** Contracts.ts is one module by construction — the tail does not split either ([33f597a7](https://github.com/NamesMT/home-hosted/commit/33f597a7))
- **gotchas:** Correct the entry that blamed the fixture for a slow route ([82d57bf1](https://github.com/NamesMT/home-hosted/commit/82d57bf1))
- **gotchas:** Measure the whole suite, and know which slowness to leave alone ([09280471](https://github.com/NamesMT/home-hosted/commit/09280471))
- **gotchas:** A probe that disagrees with curl is the probe's fault ([82dab904](https://github.com/NamesMT/home-hosted/commit/82dab904))
- **gotchas:** The panel's memory floor, and two measurement traps ([6b9a8222](https://github.com/NamesMT/home-hosted/commit/6b9a8222))
- **readme:** The dev ports were wrong, and nothing compared them to the script ([e1d18b45](https://github.com/NamesMT/home-hosted/commit/e1d18b45))
- **agents:** Name the four doc/code pairs that are compared, not trusted ([05610dbc](https://github.com/NamesMT/home-hosted/commit/05610dbc))
- **jobs:** The clock-change behaviour, and the two cron corrections in the upgrade notes ([fb6a564e](https://github.com/NamesMT/home-hosted/commit/fb6a564e))
- **gotchas:** Grep for the test before writing "nothing tests this" ([324c48cb](https://github.com/NamesMT/home-hosted/commit/324c48cb))
- **gotchas:** The UI ships from dist, so a source edit is invisible until build:ui ([4aa34064](https://github.com/NamesMT/home-hosted/commit/4aa34064))
- **releasing:** The pre-dispatch sequence is commands now, and the machinery fails loudly ([002fa935](https://github.com/NamesMT/home-hosted/commit/002fa935))
- **releasing:** A green platform run is a claim about one sha ([a6c6ef06](https://github.com/NamesMT/home-hosted/commit/a6c6ef06))
- **gotchas:** `^` anchors are CRLF-safe; spelling the newline is the trap ([b9a48639](https://github.com/NamesMT/home-hosted/commit/b9a48639))
- **releasing:** Drive the exposure rule against the built binary, not just its test ([19628ed9](https://github.com/NamesMT/home-hosted/commit/19628ed9))
- **gotchas:** Compress the tail entries to the file's one-line rule form ([9ab23fbe](https://github.com/NamesMT/home-hosted/commit/9ab23fbe))
- **releasing:** Drop the post-mortems, keep the rules they produced ([36cd59dc](https://github.com/NamesMT/home-hosted/commit/36cd59dc))
- State each fact once, in the doc that owns it ([71479945](https://github.com/NamesMT/home-hosted/commit/71479945))
- Tighten the remaining long paragraphs, and fix a restart-field list ([bb6a35de](https://github.com/NamesMT/home-hosted/commit/bb6a35de))
- State each shared fact once, in the doc that owns it ([f7f80a1c](https://github.com/NamesMT/home-hosted/commit/f7f80a1c))
- **gotchas:** Cut the remaining discovery narrative from four entries ([55c821c5](https://github.com/NamesMT/home-hosted/commit/55c821c5))
- **security:** Drop the probe narrative behind the config-is-execution rule ([4248febc](https://github.com/NamesMT/home-hosted/commit/4248febc))
- Cross-link the facts that two docs each restated ([86583b6b](https://github.com/NamesMT/home-hosted/commit/86583b6b))
- **api:** Drop a duplicated JOB_RUNNING row and the refused-list restatement ([dbbbde13](https://github.com/NamesMT/home-hosted/commit/dbbbde13))
- **readings:** Compress the band and probe narratives to the facts ([631ba86a](https://github.com/NamesMT/home-hosted/commit/631ba86a))
- **api:** Stop naming the lifecycle codes three times ([e45eea08](https://github.com/NamesMT/home-hosted/commit/e45eea08))
- **readings:** Drop the two remaining post-mortem clauses ([f9ce138c](https://github.com/NamesMT/home-hosted/commit/f9ce138c))
- **servers:** State the --with-persistent stop rule once ([161c7778](https://github.com/NamesMT/home-hosted/commit/161c7778))
- **gotchas:** Merge the two stale-build entries, drop the process meta, fix the section ([6c54aab3](https://github.com/NamesMT/home-hosted/commit/6c54aab3))
- Separate decisions from working rules, and cut one restated section ([1b8a78b8](https://github.com/NamesMT/home-hosted/commit/1b8a78b8))
- **agents:** Cut narrative and restated rules; add task-map rows for jobs, accounts, secrets, deploy and import ([45419068](https://github.com/NamesMT/home-hosted/commit/45419068))
- Shorten the user docs, say each fact once, and fix claims that drifted from the code ([8ee9ae7e](https://github.com/NamesMT/home-hosted/commit/8ee9ae7e))
- README points at --help and the topic docs; CLI.md leads with the lifecycle ([a127ee29](https://github.com/NamesMT/home-hosted/commit/a127ee29))
- **jobs:** Rewrite JOBS.md for the new run model; CLI, API and upgrade notes ([22b8e152](https://github.com/NamesMT/home-hosted/commit/22b8e152))

### 🏡 Chore

- **coverage:** Drop two exclusions naming files this release deleted ([00d58bf4](https://github.com/NamesMT/home-hosted/commit/00d58bf4))
- Merge main (0.13.1) into audit-round-3 ([09d8fb1b](https://github.com/NamesMT/home-hosted/commit/09d8fb1b))
- **lint:** Add knip, and remove the three dead exports it proved ([237391a7](https://github.com/NamesMT/home-hosted/commit/237391a7))
- **review:** Give the review task a report location that still exists ([69be9098](https://github.com/NamesMT/home-hosted/commit/69be9098))
- **scripts:** Comments say a non-obvious why in a line or two ([35095344](https://github.com/NamesMT/home-hosted/commit/35095344))
- Retarget the release to 0.20.0; drop stale doc citations ([24cfc1cc](https://github.com/NamesMT/home-hosted/commit/24cfc1cc))

### ✅ Tests

- **config:** Migrate reads the stamp through readConfigStamp ([c8d3c1f6](https://github.com/NamesMT/home-hosted/commit/c8d3c1f6))
- No test reaches the host's shared %ProgramData% helper ([ac44b36e](https://github.com/NamesMT/home-hosted/commit/ac44b36e))
- **panel:** Type the DDNS domains the zone listing test seeds ([4d1cb1a1](https://github.com/NamesMT/home-hosted/commit/4d1cb1a1))
- Setup-temp's argument-only helpers are pure for the isolation scan ([3960a7e1](https://github.com/NamesMT/home-hosted/commit/3960a7e1))
- **jobs:** The tick-cache test asserts the cache's real promise ([b61ab30f](https://github.com/NamesMT/home-hosted/commit/b61ab30f))
- **jobs:** An event-order assertion that depends on the host, not a rule ([e2ed6aac](https://github.com/NamesMT/home-hosted/commit/e2ed6aac))
- **ui:** Hold the route guard to every workspace route ([7bb8f340](https://github.com/NamesMT/home-hosted/commit/7bb8f340))
- **jobs:** Cover the job log route's client, so the shared module's floor holds ([2cfca59a](https://github.com/NamesMT/home-hosted/commit/2cfca59a))
- **cli:** Pin `job log`, the way in to a run's own output ([a4fcc5bb](https://github.com/NamesMT/home-hosted/commit/a4fcc5bb))
- **service:** The ownership and passwd tests only run where the facts exist ([dbeca2d9](https://github.com/NamesMT/home-hosted/commit/dbeca2d9))
- **service:** Assert the ownership marker per format, not per host platform ([8383753c](https://github.com/NamesMT/home-hosted/commit/8383753c))
- **frame:** Pin what the state frame touches, because a time budget cannot see it ([a8e6d13b](https://github.com/NamesMT/home-hosted/commit/a8e6d13b))
- **api:** Sweep the whole workspace boundary instead of the routes somebody remembered ([44674f66](https://github.com/NamesMT/home-hosted/commit/44674f66))
- **supervisor:** Prove a stop that lands mid-start wins, leaving no process behind ([eb78e35a](https://github.com/NamesMT/home-hosted/commit/eb78e35a))
- **spec:** Prove every mounted route is documented, and back ([91f6de0d](https://github.com/NamesMT/home-hosted/commit/91f6de0d))
- **release:** Pin the migration above the changelog, where it is read ([148266ad](https://github.com/NamesMT/home-hosted/commit/148266ad))
- **backups:** The traversal assertion must name the guard, not just fail somehow ([2bcfe7d8](https://github.com/NamesMT/home-hosted/commit/2bcfe7d8))
- **cli:** Pin both --json shapes, which nothing checked ([32859ff8](https://github.com/NamesMT/home-hosted/commit/32859ff8))
- **noc-console:** A button with no accessible name is the next select ([fc89084b](https://github.com/NamesMT/home-hosted/commit/fc89084b))
- **ui:** One accessible-name rule for both UIs, not half of one each ([a326116e](https://github.com/NamesMT/home-hosted/commit/a326116e))
- **smoke:** Check focus after Escape, and stop assuming the palette opened ([3e7076ba](https://github.com/NamesMT/home-hosted/commit/3e7076ba))
- **ui:** Guard noc-console's scroller, which was covered by nothing ([1bb610a3](https://github.com/NamesMT/home-hosted/commit/1bb610a3))
- **smoke:** Assert the page is still at the route asked for, after the router settles ([90420d42](https://github.com/NamesMT/home-hosted/commit/90420d42))
- **smoke:** The heading must be the page the route names, not just any heading ([9f9c2b28](https://github.com/NamesMT/home-hosted/commit/9f9c2b28))
- **api:** Match the subcommand, not the literal prefix, in two refusal messages ([af491451](https://github.com/NamesMT/home-hosted/commit/af491451))
- **contracts:** Discover the patch groups instead of trusting a hand-written list ([a3fae35f](https://github.com/NamesMT/home-hosted/commit/a3fae35f))
- **uis:** Discover the UIs instead of listing them in six guards ([b951a4d3](https://github.com/NamesMT/home-hosted/commit/b951a4d3))
- **smoke:** Save a settings form and read the value back from the panel ([33e48396](https://github.com/NamesMT/home-hosted/commit/33e48396))
- **uis:** Finish the discovery sweep — 23 sites, not the five I called done ([aa2e8b7c](https://github.com/NamesMT/home-hosted/commit/aa2e8b7c))
- **support:** Sweep the temp state a killed test run leaves behind ([f1035ba4](https://github.com/NamesMT/home-hosted/commit/f1035ba4))
- **cli:** Cover `init`, which scaffolds a project and had no tests at all ([82549e0b](https://github.com/NamesMT/home-hosted/commit/82549e0b))
- **nanny:** Skip the successor-pipe test on Windows, where its premise does not exist ([30a19e4d](https://github.com/NamesMT/home-hosted/commit/30a19e4d))
- **frame:** Guard the synchronous spawn the rule forbids, which only the disk half covered ([31c00545](https://github.com/NamesMT/home-hosted/commit/31c00545))
- **smoke:** Walk the per-server page, which no route table could reach ([66f0566f](https://github.com/NamesMT/home-hosted/commit/66f0566f))
- **cli:** Wait for the ready line instead of a fixed 8 s budget ([dd753a3f](https://github.com/NamesMT/home-hosted/commit/dd753a3f))
- **shared:** Pin every shared type name, and fix the seven duplicates it found ([661a3206](https://github.com/NamesMT/home-hosted/commit/661a3206))
- **noc-console:** Mount the restart badge instead of scanning for its text ([2e958c1b](https://github.com/NamesMT/home-hosted/commit/2e958c1b))
- **wsl:** Mock the Windows side in the /mnt/c case instead of spawning it ([e09f06b9](https://github.com/NamesMT/home-hosted/commit/e09f06b9))
- **middleware:** Give the six-request proxy case a budget it can finish under ([37bc679c](https://github.com/NamesMT/home-hosted/commit/37bc679c))
- **middleware:** Make the proxy case stop installing an engine, 29s -> 2.6s ([b334898b](https://github.com/NamesMT/home-hosted/commit/b334898b))
- **scripts:** Widen the action walk to secrets and workspace settings, and report its coverage ([2a5f7b4c](https://github.com/NamesMT/home-hosted/commit/2a5f7b4c))
- **scripts:** Walk workspace CRUD and the server lifecycle ([27e6d211](https://github.com/NamesMT/home-hosted/commit/27e6d211))
- **scripts:** Walk backup restore, the one path that overwrites a live host ([af97d299](https://github.com/NamesMT/home-hosted/commit/af97d299))
- **scripts:** Walk the notification policy and a destination, and catch a collateral overwrite ([c2b2f129](https://github.com/NamesMT/home-hosted/commit/c2b2f129))
- **api:** Pin what compression must compress AND what it must leave alone ([4d715334](https://github.com/NamesMT/home-hosted/commit/4d715334))
- **docs:** Check the sample entry against serverSchema, the third doc/code pair ([90acd03f](https://github.com/NamesMT/home-hosted/commit/90acd03f))
- **scripts:** Walk deploy through the running panel, a path no test reached ([11e7f0d1](https://github.com/NamesMT/home-hosted/commit/11e7f0d1))
- **scripts:** Cover deploy on BOTH live routes, not just the one the comment named ([4c9837d9](https://github.com/NamesMT/home-hosted/commit/4c9837d9))
- **comments:** Test/cli — say what the name can't, drop the history ([c0eade09](https://github.com/NamesMT/home-hosted/commit/c0eade09))
- **comments:** Test/services — say what the name can't, drop the history ([12c1d783](https://github.com/NamesMT/home-hosted/commit/12c1d783))
- **comments:** Test/api — say what the name can't, drop the history ([6e42fad7](https://github.com/NamesMT/home-hosted/commit/6e42fad7))
- **comments:** Test/shared — say what the name can't, drop the history ([3acbce88](https://github.com/NamesMT/home-hosted/commit/3acbce88))
- **comments:** Test/config — say what the name can't, drop the history ([822ea695](https://github.com/NamesMT/home-hosted/commit/822ea695))
- **comments:** Test/providers — say what the name can't, drop the history ([4e297455](https://github.com/NamesMT/home-hosted/commit/4e297455))
- **comments:** Test/helpers — say what the name can't, drop the history ([71e6979a](https://github.com/NamesMT/home-hosted/commit/71e6979a))
- **comments:** Test/middleware — say what the name can't, drop the history ([6474ee2a](https://github.com/NamesMT/home-hosted/commit/6474ee2a))
- **comments:** Test/scripts — say what the name can't, drop the history ([37bd767a](https://github.com/NamesMT/home-hosted/commit/37bd767a))
- **comments:** Test/support — say what the name can't, drop the history ([693d9531](https://github.com/NamesMT/home-hosted/commit/693d9531))
- **comments:** Uis/stock/test — say what the name can't, drop the history ([8d72f012](https://github.com/NamesMT/home-hosted/commit/8d72f012))
- **comments:** Uis/noc-console/test — say what the name can't, drop the history ([cd36cf47](https://github.com/NamesMT/home-hosted/commit/cd36cf47))
- **api:** Expect 201 from POST /api/backups in the scope tests ([780bdbf5](https://github.com/NamesMT/home-hosted/commit/780bdbf5))
- **backups:** Give the named-secrets case non-empty collections ([c322b892](https://github.com/NamesMT/home-hosted/commit/c322b892))
- **verify-actions:** Follow a job run by its runId ([7434f811](https://github.com/NamesMT/home-hosted/commit/7434f811))

### 🤖 CI

- **smoke:** Run the browser pass on every push, instead of when someone remembers ([8fe6daf6](https://github.com/NamesMT/home-hosted/commit/8fe6daf6))
- **release:** Walk the routes in a browser before anything is published ([6bc35fb7](https://github.com/NamesMT/home-hosted/commit/6bc35fb7))
- **quickcheck:** Name the build step for what it covers, and say why it cannot be dropped ([8bf1b5a2](https://github.com/NamesMT/home-hosted/commit/8bf1b5a2))
- **smoke:** Run the mutating walk on every push ([861e6296](https://github.com/NamesMT/home-hosted/commit/861e6296))
- **smoke:** Run the auth audit against a live panel on every push ([c50ef773](https://github.com/NamesMT/home-hosted/commit/c50ef773))
- **deps:** Audit shipped dependencies on every push, so the next advisory is caught ([60d77a94](https://github.com/NamesMT/home-hosted/commit/60d77a94))

#### ⚠️ Breaking Changes

- **openapi:** ⚠️  A spec a code generator can actually generate from ([46b350ac](https://github.com/NamesMT/home-hosted/commit/46b350ac))
- **servers:** ⚠️  The server view says when a config change needs a restart ([f797cab9](https://github.com/NamesMT/home-hosted/commit/f797cab9))
- **api:** ⚠️  A stream resumes from where it left off instead of refetching ([01606a79](https://github.com/NamesMT/home-hosted/commit/01606a79))
- **auth:** ⚠️  Named, scoped API tokens — and the old one migrates to `default` ([b25862eb](https://github.com/NamesMT/home-hosted/commit/b25862eb))
- **auth:** ⚠️  Accounts replace the password and the API token (part 2: API, CLI, boot) ([7412acec](https://github.com/NamesMT/home-hosted/commit/7412acec))
- **auth:** ⚠️  Accounts replace the password and the API token (part 3: tests) ([bd3cf5bf](https://github.com/NamesMT/home-hosted/commit/bd3cf5bf))
- **auth:** ⚠️  Accounts replace the password and the API token (part 4: both UIs) ([3b95f96d](https://github.com/NamesMT/home-hosted/commit/3b95f96d))
- **jobs:** ⚠️  `kind` leaves the server entry, and jobs get their own API ([1b58369b](https://github.com/NamesMT/home-hosted/commit/1b58369b))
- **ui:** ⚠️  Set a secret's name and its value in one place ([14d255d0](https://github.com/NamesMT/home-hosted/commit/14d255d0))
- **jobs:** ⚠️  Durable run history, per-job validation, async run API ([abdceeb3](https://github.com/NamesMT/home-hosted/commit/abdceeb3))
- **proxy:** ⚠️  Verify https upstream certificates unless a route opts out ([9be26721](https://github.com/NamesMT/home-hosted/commit/9be26721))
- **proxy:** ⚠️  An "Automatic" DNS-01 account answers only for names in its zones ([1d5b4613](https://github.com/NamesMT/home-hosted/commit/1d5b4613))
- **auth:** ⚠️  Hold exposure beyond loopback to a 12-character password ([241a9b4f](https://github.com/NamesMT/home-hosted/commit/241a9b4f))
- **api:** ⚠️  Query flags and counts are parsed, and an impossible value is a 400 ([30726be7](https://github.com/NamesMT/home-hosted/commit/30726be7))
- **cron:** ⚠️  A repeated wall-clock minute is one occurrence, not two ([081eed22](https://github.com/NamesMT/home-hosted/commit/081eed22))
- **cron:** ⚠️  A star-leading day field still filters — restoring Vixie's rule I broke ([9c2f09c2](https://github.com/NamesMT/home-hosted/commit/9c2f09c2))
- **security:** ⚠️  A Host header with userinfo bypassed the DNS-rebinding guard ([b292939f](https://github.com/NamesMT/home-hosted/commit/b292939f))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))
- Status` Starts The Panel At Boot

## v0.13.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.13.0...v0.13.1)

### 🩹 Fixes

- **windows:** Hide the console window of every helper process ([#1](https://github.com/NamesMT/home-hosted/pull/1))

### 📖 Documentation

- **upgrading:** Drop the 0.13.0 section now that it has shipped ([2ded2f2](https://github.com/NamesMT/home-hosted/commit/2ded2f2))

### ❤️ Contributors

- Trung Dang ([@NamesMT](https://github.com/NamesMT))
- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.13.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.12.0...v0.13.0)

### 🚀 Enhancements

- **ui:** Show a broken settings.json in both UIs, not only the log ([abf163f](https://github.com/NamesMT/home-hosted/commit/abf163f))
- **uis:** Stop reconnecting on a local-only refusal; show backup-create warnings ([648a0a4](https://github.com/NamesMT/home-hosted/commit/648a0a4))

### 🔥 Performance

- **proc:** One process scan per second for every workspace ([9c62a92](https://github.com/NamesMT/home-hosted/commit/9c62a92))
- **logs:** Read a log tail backwards once, without blocking the event loop ([584801d](https://github.com/NamesMT/home-hosted/commit/584801d))
- **stock:** Load the heavier pages on first visit ([8718d2d](https://github.com/NamesMT/home-hosted/commit/8718d2d))
- Build ArkType schemas on first use, not at import ([8dd29b0](https://github.com/NamesMT/home-hosted/commit/8dd29b0))
- **supervisor:** One tick at a time, restarts off the tick, cached orphan births ([a85ca1b](https://github.com/NamesMT/home-hosted/commit/a85ca1b))
- Route modules build no schema at import ([8e05507](https://github.com/NamesMT/home-hosted/commit/8e05507))
- **backups:** Remember the last scheduled archive instead of listing every second ([c74c42b](https://github.com/NamesMT/home-hosted/commit/c74c42b))
- **noc-console:** Build the config page's placeholder entry on use, not at import ([1c310cb](https://github.com/NamesMT/home-hosted/commit/1c310cb))

### 🩹 Fixes

- **host:** No blocking vm_stat, and a hung mount cannot exhaust the thread pool ([9cf6221](https://github.com/NamesMT/home-hosted/commit/9cf6221))
- **webhook:** A failure message quotes the URL as configured, not expanded ([4f15060](https://github.com/NamesMT/home-hosted/commit/4f15060))
- **supervisor:** Give a bootstrap's stdout and stderr their own line splitter ([29005af](https://github.com/NamesMT/home-hosted/commit/29005af))
- **logs:** Decode a multibyte character split across two chunks ([6ab192b](https://github.com/NamesMT/home-hosted/commit/6ab192b))
- **logs:** Drain the old file before following a rotation ([b89498a](https://github.com/NamesMT/home-hosted/commit/b89498a))
- **config:** Keep the running defaults when settings.json fails the schema ([f3ba0ca](https://github.com/NamesMT/home-hosted/commit/f3ba0ca))
- **panel:** Reserve a workspace removal before awaiting, and drop it from the registry first ([586a781](https://github.com/NamesMT/home-hosted/commit/586a781))
- **panel:** Watch the global settings.json and reload hand edits ([934149b](https://github.com/NamesMT/home-hosted/commit/934149b))
- **config:** Refuse a save over an on-disk edit the panel has not read ([abd1770](https://github.com/NamesMT/home-hosted/commit/abd1770))
- **history:** Flush only a pending save on dispose ([57c4a7a](https://github.com/NamesMT/home-hosted/commit/57c4a7a))
- **secrets:** Carry unknown top-level keys through a write ([4108d29](https://github.com/NamesMT/home-hosted/commit/4108d29))
- **uis:** One shared live store, which reconnects after a panel restart ([4cd502d](https://github.com/NamesMT/home-hosted/commit/4cd502d))
- **stock:** Log search keeps its place when new lines arrive ([2ff9340](https://github.com/NamesMT/home-hosted/commit/2ff9340))
- **noc-console:** Keep following the log once its buffer is full ([1ba91b3](https://github.com/NamesMT/home-hosted/commit/1ba91b3))
- **noc-console:** Modal dialogs keep focus and close one per Escape ([aee3066](https://github.com/NamesMT/home-hosted/commit/aee3066))
- **supervisor:** A compose entry's memory ceiling waits for its containers ([b068bed](https://github.com/NamesMT/home-hosted/commit/b068bed))
- **supervisor:** A run keeps the persistent mode it started with ([c586f5c](https://github.com/NamesMT/home-hosted/commit/c586f5c))
- **supervisor:** A staged load waits for its own run, or stays staged ([a16431c](https://github.com/NamesMT/home-hosted/commit/a16431c))
- **process:** A bare command PATH resolves to a .cmd is spawned through a shell ([7f1aa98](https://github.com/NamesMT/home-hosted/commit/7f1aa98))
- **supervisor:** A bootstrap runs in its own group, through a shell for a .cmd ([8a88678](https://github.com/NamesMT/home-hosted/commit/8a88678))
- **nanny:** Signal a nanny's recorded child only while it is that child ([b2f8433](https://github.com/NamesMT/home-hosted/commit/b2f8433))
- **supervisor:** Any entry's pid that survives its stop is a conflict ([13387df](https://github.com/NamesMT/home-hosted/commit/13387df))
- **supervisor:** A restart whose stop left a survivor does not start ([589fd4d](https://github.com/NamesMT/home-hosted/commit/589fd4d))
- **supervisor:** Only boot reports a nanny that died while the panel was away ([49c39cf](https://github.com/NamesMT/home-hosted/commit/49c39cf))
- **supervisor:** A dependsOn cycle does not wait out its start timeout ([1b88841](https://github.com/NamesMT/home-hosted/commit/1b88841))
- **state:** Read-only commands no longer seed a fresh home; .hh is 0700 whoever creates it ([ae193eb](https://github.com/NamesMT/home-hosted/commit/ae193eb))
- **cli:** Backup refuses unattended apply without --confirm, and flags its action ignores ([05c3b85](https://github.com/NamesMT/home-hosted/commit/05c3b85))
- **cli:** Restart validates up's flags first and stops when down fails; a shared port is not ours ([b6162d1](https://github.com/NamesMT/home-hosted/commit/b6162d1))
- **cli:** Logs refuses a --lines that is not a whole number of at least 1 ([253fe9d](https://github.com/NamesMT/home-hosted/commit/253fe9d))
- **cli:** Honest set-password wording, hints that keep --home, a failed init install exits 1 ([df66892](https://github.com/NamesMT/home-hosted/commit/df66892))
- **cli:** Usage shows RESTARTS, so a restart loop is visible ([6e5331c](https://github.com/NamesMT/home-hosted/commit/6e5331c))
- **cli:** Full --help is built from every command's section; help <cmd> is <cmd> --help ([2792e96](https://github.com/NamesMT/home-hosted/commit/2792e96))
- **security:** ⚠️  With no password in force, /api answers only this machine; logout is public ([9c75ab0](https://github.com/NamesMT/home-hosted/commit/9c75ab0))
- **security:** Only this machine sets the first password, not a remote API token ([dcc8b88](https://github.com/NamesMT/home-hosted/commit/dcc8b88))
- **security:** Installing a custom UI needs a session, not an API token ([2fddaae](https://github.com/NamesMT/home-hosted/commit/2fddaae))
- **security:** Event streams end when their credential stops being valid ([cbcfb99](https://github.com/NamesMT/home-hosted/commit/cbcfb99))
- **api:** Validate POST /api/backups/restore's confirm query ([4d40dc5](https://github.com/NamesMT/home-hosted/commit/4d40dc5))
- **api:** Spec POST /_hh/backups as the plan or the archive it answers ([a06ad8b](https://github.com/NamesMT/home-hosted/commit/a06ad8b))
- **api:** The stored-entry response no longer publishes additionalProperties: false ([b65299f](https://github.com/NamesMT/home-hosted/commit/b65299f))
- **api:** The spec names /api/auth/logout as public, from the guard's own list ([d39ad50](https://github.com/NamesMT/home-hosted/commit/d39ad50))
- **api:** Every failure speaks the { message, code } envelope ([a852374](https://github.com/NamesMT/home-hosted/commit/a852374))
- **security:** The client refuses to send a token over plain http to another host ([722edb2](https://github.com/NamesMT/home-hosted/commit/722edb2))
- **security:** /healthz honours the local run.json token only from this machine ([6edfa1d](https://github.com/NamesMT/home-hosted/commit/6edfa1d))
- **security:** A panel-wide cap on failed sign-ins; attempt records bounded on insert ([4b897ad](https://github.com/NamesMT/home-hosted/commit/4b897ad))
- **backups:** Capture a declared path that is itself a symlink, and warn on an empty capture ([c10b21f](https://github.com/NamesMT/home-hosted/commit/c10b21f))
- **backups:** Give every declared data path its own archive slug ([6167170](https://github.com/NamesMT/home-hosted/commit/6167170))
- **config:** Never let an unusable hand edit become the save baseline ([0dfa4db](https://github.com/NamesMT/home-hosted/commit/0dfa4db))
- **notifications:** Never follow a webhook receiver's redirect ([6fb1415](https://github.com/NamesMT/home-hosted/commit/6fb1415))
- **proxy:** Hold an external route to the panel's own listener to the exposure rule ([da034a8](https://github.com/NamesMT/home-hosted/commit/da034a8))
- **proxy:** Apply the exposure rule on restore and on every engine re-apply ([6f62726](https://github.com/NamesMT/home-hosted/commit/6f62726))
- **proxy:** Route the most specific path first on a shared hostname ([96377e7](https://github.com/NamesMT/home-hosted/commit/96377e7))
- **ddns:** Resend edited record options, and give each request its own deadline ([19ebdce](https://github.com/NamesMT/home-hosted/commit/19ebdce))
- **uis:** Each action reports its own outcome; a failed refresh no longer fails it ([0bdf830](https://github.com/NamesMT/home-hosted/commit/0bdf830))
- **uis:** One shared server edit form; cleared boxes keep their value, hooks in seconds ([a5219ca](https://github.com/NamesMT/home-hosted/commit/a5219ca))
- **stock:** The command palette no longer stops every server without confirming ([4372154](https://github.com/NamesMT/home-hosted/commit/4372154))
- **uis:** An uploaded UI's missing file count and upload time are left out, not shown as 0 ([5674519](https://github.com/NamesMT/home-hosted/commit/5674519))
- **uis:** Settings saves no longer revert another client's change ([047c9c7](https://github.com/NamesMT/home-hosted/commit/047c9c7))
- **uis:** A DDNS draft is never saved into another workspace ([11f7006](https://github.com/NamesMT/home-hosted/commit/11f7006))
- **supervisor:** A child that died with the panel is a crash, not a clean stop ([72d286e](https://github.com/NamesMT/home-hosted/commit/72d286e))
- **security:** A credential restore is refused to a token, whichever way it is spelled ([566a369](https://github.com/NamesMT/home-hosted/commit/566a369))
- **security:** An exposure rule that asks where a route goes, not what it is called ([27043c2](https://github.com/NamesMT/home-hosted/commit/27043c2))
- **cli:** Honest names for what the commands report, and a guard that sees deletions ([fea541a](https://github.com/NamesMT/home-hosted/commit/fea541a))
- **supervisor:** A supervised child outlives the panel, by writing to a file it owns ([61a63d0](https://github.com/NamesMT/home-hosted/commit/61a63d0))
- **uis:** The stock Logs page lost its workspace, and a dropped backlog could fabricate a line ([2379edf](https://github.com/NamesMT/home-hosted/commit/2379edf))
- The cross-platform gate was red for four reasons, one of them mine ([e7eb773](https://github.com/NamesMT/home-hosted/commit/e7eb773))

### 💅 Refactors

- **client:** Root `api` at /api, so calls read `hh.api.servers` ([7dba05d](https://github.com/NamesMT/home-hosted/commit/7dba05d))
- **telegram:** Call the Bot API with fetch, drop grammy ([13ae063](https://github.com/NamesMT/home-hosted/commit/13ae063))
- **panel:** Drop the history load reloadAll could never perform ([baad77a](https://github.com/NamesMT/home-hosted/commit/baad77a))
- Delete exports and methods nothing calls ([91acc5c](https://github.com/NamesMT/home-hosted/commit/91acc5c))
- **supervisor:** Drop the tick's unreachable backoff retry ([1474520](https://github.com/NamesMT/home-hosted/commit/1474520))
- **backups:** Merge a restored secrets file once, and drop a dead dump check ([2a26f99](https://github.com/NamesMT/home-hosted/commit/2a26f99))
- **uis:** One cloneListenerDraft in src/shared; drop unused exports ([576ce57](https://github.com/NamesMT/home-hosted/commit/576ce57))
- **uis:** One API client for both UIs, so a new route costs one wrapper ([23dd894](https://github.com/NamesMT/home-hosted/commit/23dd894))
- **backups:** Split applyRestore into named phases ([a3a8f70](https://github.com/NamesMT/home-hosted/commit/a3a8f70))
- **backups:** Cut planDataItems into the three things it was doing ([7a927a3](https://github.com/NamesMT/home-hosted/commit/7a927a3))
- **ui-update:** Return the failure instead of throwing it ten lines down ([c5a25e8](https://github.com/NamesMT/home-hosted/commit/c5a25e8))
- **contracts:** Un-export the 58 schemas nothing outside the module reads ([37c90ee](https://github.com/NamesMT/home-hosted/commit/37c90ee))
- **proxy:** Move the certificate desk out of the 2233-line service ([61d7051](https://github.com/NamesMT/home-hosted/commit/61d7051))

### 📖 Documentation

- **agents:** Condense GOTCHAS to one line of trap and rule per entry ([7e5cd99](https://github.com/NamesMT/home-hosted/commit/7e5cd99))
- **agents:** Fix stale architecture facts and trim the history ([407ec03](https://github.com/NamesMT/home-hosted/commit/407ec03))
- **agents:** Keep only the unreleased version in UPGRADING ([bc6678a](https://github.com/NamesMT/home-hosted/commit/bc6678a))
- **agents:** Name the directory route files and shorten the test-home rule ([93580bf](https://github.com/NamesMT/home-hosted/commit/93580bf))
- **servers:** A dependsOn cycle does not wait on itself ([e5b562c](https://github.com/NamesMT/home-hosted/commit/e5b562c))
- Match the CLI fixes; drop RESTORE_DEMO.md for a worked example in BACKUPS.md ([bee8ed1](https://github.com/NamesMT/home-hosted/commit/bee8ed1))
- **agents:** Upgrade notes and traps from the audit fixes ([01f8e52](https://github.com/NamesMT/home-hosted/commit/01f8e52))
- Make the docs true, and lead the README with what a plain supervisor cannot do ([9d08b58](https://github.com/NamesMT/home-hosted/commit/9d08b58))
- **servers:** Say where a server's output goes, and what the bounds actually are ([b22654e](https://github.com/NamesMT/home-hosted/commit/b22654e))
- **agents:** Record that the patch mirror is hand-written on purpose ([8f1fe42](https://github.com/NamesMT/home-hosted/commit/8f1fe42))
- **upgrading:** The three things 0.13.0 asks a person to do ([9e7d76f](https://github.com/NamesMT/home-hosted/commit/9e7d76f))

### 📦 Build

- A cached parallel quickcheck, and dev gates between it and the full one ([7098ff1](https://github.com/NamesMT/home-hosted/commit/7098ff1))
- **test:** Check:fast is the sinceLastRun gate; record test dependencies ([cd9de7e](https://github.com/NamesMT/home-hosted/commit/cd9de7e))

### 🏡 Chore

- **noc-console:** Drop the unused typed RPC client ([343b8fd](https://github.com/NamesMT/home-hosted/commit/343b8fd))
- **stock:** Drop 54 catalog rows nothing reads ([acd7ed5](https://github.com/NamesMT/home-hosted/commit/acd7ed5))
- **state:** Drop a re-export barrel nothing imported ([bdcaa6b](https://github.com/NamesMT/home-hosted/commit/bdcaa6b))

### ✅ Tests

- **noc-console:** The add-server mock answers an action result ([c5c9e8a](https://github.com/NamesMT/home-hosted/commit/c5c9e8a))
- **cli:** The EPIPE case reports the CLI's stderr when it fails ([2a4349d](https://github.com/NamesMT/home-hosted/commit/2a4349d))
- Split the supervisor suite into three files ([16a9f78](https://github.com/NamesMT/home-hosted/commit/16a9f78))
- Split the CLI smoke suite into four files ([be60428](https://github.com/NamesMT/home-hosted/commit/be60428))
- Split the backup restore outcome suite into four files ([3f18c3e](https://github.com/NamesMT/home-hosted/commit/3f18c3e))
- Split the server-action CLI suite into three files ([9e907bd](https://github.com/NamesMT/home-hosted/commit/9e907bd))
- Split the backup flag guards into two files ([a39c002](https://github.com/NamesMT/home-hosted/commit/a39c002))
- Split the down --with-persistent suite into two files ([487dd97](https://github.com/NamesMT/home-hosted/commit/487dd97))
- Split the PanelService suite into two files ([7563364](https://github.com/NamesMT/home-hosted/commit/7563364))
- Give print-config and restore --from their own files ([da9ec09](https://github.com/NamesMT/home-hosted/commit/da9ec09))
- One port allocator, per-worker blocks below every ephemeral range ([d2950a2](https://github.com/NamesMT/home-hosted/commit/d2950a2))
- Assert the server patch parse against type.errors, not Error ([65259d6](https://github.com/NamesMT/home-hosted/commit/65259d6))
- Merge the three cli-status suites into one file with one panel ([6b6d529](https://github.com/NamesMT/home-hosted/commit/6b6d529))
- Drop the duplicate name-and---from refusal from restore --from ([2f7b6d7](https://github.com/NamesMT/home-hosted/commit/2f7b6d7))
- Launch the CLI through run-cli instead of hand-rolled spawnSync calls ([d26108c](https://github.com/NamesMT/home-hosted/commit/d26108c))
- Drop source-scan tests a behaviour test already covers ([3f0d088](https://github.com/NamesMT/home-hosted/commit/3f0d088))
- **api:** Allow the optional backup-create warnings in the declared-keys check ([225be53](https://github.com/NamesMT/home-hosted/commit/225be53))
- Fixtures for an offline CLI that no longer seeds a home ([96ab0d9](https://github.com/NamesMT/home-hosted/commit/96ab0d9))
- The reachability scans read git's file list, not a directory walk ([4014e29](https://github.com/NamesMT/home-hosted/commit/4014e29))
- **backups:** Compare the copied path to a resolved root, so macOS passes ([5d664a7](https://github.com/NamesMT/home-hosted/commit/5d664a7))
- **contracts:** Guard every nested patch group, not three of them ([08e52be](https://github.com/NamesMT/home-hosted/commit/08e52be))
- Two folds — a restated conversion rule, and a guard filed under one UI ([f2db7ba](https://github.com/NamesMT/home-hosted/commit/f2db7ba))

### 🤖 CI

- Test what a push reaches since the last green run; full suite on dispatch and release ([1813109](https://github.com/NamesMT/home-hosted/commit/1813109))

#### ⚠️ Breaking Changes

- **security:** ⚠️  With no password in force, /api answers only this machine; logout is public ([9c75ab0](https://github.com/NamesMT/home-hosted/commit/9c75ab0))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.12.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.11.0...v0.12.0)

### 🚀 Enhancements

- **cli:** A `usage` command, and `logs <id>` for one server ([49896d3](https://github.com/NamesMT/home-hosted/commit/49896d3))
- **cli:** Report whether the last stop was deliberate ([3c53496](https://github.com/NamesMT/home-hosted/commit/3c53496))
- **usage:** Show the history window, not only the current sample ([a3edabe](https://github.com/NamesMT/home-hosted/commit/a3edabe))
- **status:** Show the server inventory, which the CLI could already read ([53f0ede](https://github.com/NamesMT/home-hosted/commit/53f0ede))
- ⚠️  Harden the panel, fix lifecycle races, ship a typed client ([85246ef](https://github.com/NamesMT/home-hosted/commit/85246ef))

### 🩹 Fixes

- **cli:** Make `up --print-config` change nothing ([a172242](https://github.com/NamesMT/home-hosted/commit/a172242))
- **init:** Hand over a block that works, and name pages that exist ([53de057](https://github.com/NamesMT/home-hosted/commit/53de057))
- **supervisor:** A memory ceiling acts on an adopted process too ([cfcf868](https://github.com/NamesMT/home-hosted/commit/cfcf868))
- **supervisor:** A refusal names the server that holds the port ([2317f6e](https://github.com/NamesMT/home-hosted/commit/2317f6e))
- **panel:** A hand-lowered logs.keep prunes the rotations it no longer covers ([23b6d43](https://github.com/NamesMT/home-hosted/commit/23b6d43))
- **api:** A misspelt ?workspace is refused, not applied to the default workspace ([4150276](https://github.com/NamesMT/home-hosted/commit/4150276))
- **cli:** A refusal goes to stderr even when the command has more to say ([bd8b241](https://github.com/NamesMT/home-hosted/commit/bd8b241))
- **cli:** `up` refuses a flag the running panel contradicts ([2950d5e](https://github.com/NamesMT/home-hosted/commit/2950d5e))
- **config:** A settings file that cannot be parsed is not a migration candidate ([7c84f6c](https://github.com/NamesMT/home-hosted/commit/7c84f6c))
- **cli:** `migrate --dry-run` describes the restamping it would do ([a1cdc93](https://github.com/NamesMT/home-hosted/commit/a1cdc93))
- **cli:** `up` refuses a flag only when it disagrees, and pin the wiring ([1b33cb5](https://github.com/NamesMT/home-hosted/commit/1b33cb5))
- **cli:** `start` says when the entry it spawned is already gone ([d9a0a30](https://github.com/NamesMT/home-hosted/commit/d9a0a30))
- **cli:** Liveness is always present, and `down` reports a panel it cannot identify ([5dda90a](https://github.com/NamesMT/home-hosted/commit/5dda90a))
- **health:** One "needs attention" rule for /healthz and both UIs ([5b4fb48](https://github.com/NamesMT/home-hosted/commit/5b4fb48))
- **cli:** `logs` and `status` name the workspace the panel calls default ([ac859b1](https://github.com/NamesMT/home-hosted/commit/ac859b1))
- **logs:** Read every rotation a server log has, not only `.1` ([9693655](https://github.com/NamesMT/home-hosted/commit/9693655))
- **cli:** Refuse a `logs <id>` typo, and let `status` see a panel that lost its record ([c52bf96](https://github.com/NamesMT/home-hosted/commit/c52bf96))
- **cli:** A hint carries the state directory it was given ([be15e45](https://github.com/NamesMT/home-hosted/commit/be15e45))
- **spawn:** The EACCES message names a program this platform has ([e927ccb](https://github.com/NamesMT/home-hosted/commit/e927ccb))
- **backups:** Reclaim the staging a killed run leaves behind ([821cfde](https://github.com/NamesMT/home-hosted/commit/821cfde))
- **scripts:** A failing shorthand reports once, not twice ([b7a6fe6](https://github.com/NamesMT/home-hosted/commit/b7a6fe6))
- **ui:** The DDNS per-hostname enabled flag is a ToggleSwitch ([8ff8d5d](https://github.com/NamesMT/home-hosted/commit/8ff8d5d))
- **port:** Look up Windows listeners with two filtered netstat calls ([0abf1b4](https://github.com/NamesMT/home-hosted/commit/0abf1b4))
- Close the holes review found in the overhaul ([e8c836b](https://github.com/NamesMT/home-hosted/commit/e8c836b))
- **supervisor:** Two stops on one entry are one stop, not two racing tails ([eed2759](https://github.com/NamesMT/home-hosted/commit/eed2759))
- **cli:** Down reads the workspace defaults, so it stops inside the grace it declares ([09fce7f](https://github.com/NamesMT/home-hosted/commit/09fce7f))
- **cli:** A typo'd --workspace is a refusal, and the usage hint keeps --home ([4aa3e96](https://github.com/NamesMT/home-hosted/commit/4aa3e96))
- **backups:** The first-run password leaves the archive on every selection ([2d9c67b](https://github.com/NamesMT/home-hosted/commit/2d9c67b))
- **client:** Leaving the SSE loop closes the connection ([58f0d43](https://github.com/NamesMT/home-hosted/commit/58f0d43))
- **api:** The published spec describes the bodies these routes really answer ([23881d5](https://github.com/NamesMT/home-hosted/commit/23881d5))
- **backups:** Close the two doors the previous fix left open ([57ab277](https://github.com/NamesMT/home-hosted/commit/57ab277))
- **cli:** An unreadable settings file widens the budget; an empty registry is not a refusal ([4446fc2](https://github.com/NamesMT/home-hosted/commit/4446fc2))
- **backups:** The atomic-write leftover, and a restore that dropped a live secret ([9d83f06](https://github.com/NamesMT/home-hosted/commit/9d83f06))
- **backups:** Match the atomic leftover case-insensitively ([a5cc442](https://github.com/NamesMT/home-hosted/commit/a5cc442))

### 💅 Refactors

- **supervisor:** Drop the sibling list nobody reads ([eb2fa84](https://github.com/NamesMT/home-hosted/commit/eb2fa84))
- Drop two guards that pinned nothing ([1d4d650](https://github.com/NamesMT/home-hosted/commit/1d4d650))

### 📖 Documentation

- **media:** Refresh the README media for v0.11.0 ([10f27e9](https://github.com/NamesMT/home-hosted/commit/10f27e9))
- Close the three contract gaps the review rounds logged ([c1a518e](https://github.com/NamesMT/home-hosted/commit/c1a518e))
- Keep the end-user review log in the repo, not in /tmp ([15d20b9](https://github.com/NamesMT/home-hosted/commit/15d20b9))
- Say what the strict query rule actually costs a client ([80712db](https://github.com/NamesMT/home-hosted/commit/80712db))
- **review:** Record the attention-rule fix, and the status inventory gap ([cf7422e](https://github.com/NamesMT/home-hosted/commit/cf7422e))
- **review:** Say what the status exit code does and does not promise ([adf4f40](https://github.com/NamesMT/home-hosted/commit/adf4f40))
- **review:** Record the default-workspace disagreement, and two commands that answer from the record alone ([2aacec4](https://github.com/NamesMT/home-hosted/commit/2aacec4))
- **review:** Record the flake I could not reproduce ([c25291b](https://github.com/NamesMT/home-hosted/commit/c25291b))
- **review:** Record the logs typo and the status that denied a serving panel ([e2ebdb6](https://github.com/NamesMT/home-hosted/commit/e2ebdb6))
- **review:** Record the hint that drove a different state directory ([7abd591](https://github.com/NamesMT/home-hosted/commit/7abd591))
- **releasing:** Say what the tarball actually carries, and check it ([13bb03b](https://github.com/NamesMT/home-hosted/commit/13bb03b))
- **review:** Record the release doc that misdescribed the tarball ([d4751ea](https://github.com/NamesMT/home-hosted/commit/d4751ea))
- The header nav names Dynamic DNS, Backups, Security and the FAQ ([30e5257](https://github.com/NamesMT/home-hosted/commit/30e5257))
- **review:** Drop the row for code that no longer exists ([8d94a3b](https://github.com/NamesMT/home-hosted/commit/8d94a3b))
- **review:** Log the Windows permission hint ([f027d0c](https://github.com/NamesMT/home-hosted/commit/f027d0c))
- **review:** Log the reclaimed backup staging ([33622c9](https://github.com/NamesMT/home-hosted/commit/33622c9))
- **agents:** Fix a dead pointer and a count that had already drifted ([87b9830](https://github.com/NamesMT/home-hosted/commit/87b9830))
- **review:** Log rounds 1-3 ([e997e0a](https://github.com/NamesMT/home-hosted/commit/e997e0a))
- Rebuild the review log around what is still actionable ([452b547](https://github.com/NamesMT/home-hosted/commit/452b547))
- **servers:** What a missing `node` on PATH means, and the three ways out ([d787eee](https://github.com/NamesMT/home-hosted/commit/d787eee))
- Put every 0.12 migration where the release body will read it ([daebbee](https://github.com/NamesMT/home-hosted/commit/daebbee))
- **backups:** An archive never carries the plaintext first-run password ([c30abc8](https://github.com/NamesMT/home-hosted/commit/c30abc8))

### ✅ Tests

- **cli:** Register alreadyRunningConflict as a pure up symbol ([b693f1d](https://github.com/NamesMT/home-hosted/commit/b693f1d))
- **services:** Stop two control-server tests racing for the same port ([0a470a6](https://github.com/NamesMT/home-hosted/commit/0a470a6))
- **cli:** Sweep the scratch homes this file left in tmpdir ([450bcb3](https://github.com/NamesMT/home-hosted/commit/450bcb3))
- Stop the suite leaking scratch homes into tmpdir ([78ef465](https://github.com/NamesMT/home-hosted/commit/78ef465))
- **cli:** Own the control port, so a local panel cannot break the suite ([2945429](https://github.com/NamesMT/home-hosted/commit/2945429))
- Make the suite reliable on slow machines and WSL2 ([b6a3e22](https://github.com/NamesMT/home-hosted/commit/b6a3e22))
- **lifecycle:** Pin the stop tail against a start that lands inside it ([841b75f](https://github.com/NamesMT/home-hosted/commit/841b75f))
- Give every test file its own home, and fail the run if the real one is touched ([9d758e1](https://github.com/NamesMT/home-hosted/commit/9d758e1))

#### ⚠️ Breaking Changes

- ⚠️  Harden the panel, fix lifecycle races, ship a typed client ([85246ef](https://github.com/NamesMT/home-hosted/commit/85246ef))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.11.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.10.3...v0.11.0)

### 🚀 Enhancements

- **backups:** ⚠️  Move the selection model out of the state frame ([f6ff6ae](https://github.com/NamesMT/home-hosted/commit/f6ff6ae))
- **release:** Optionally regenerate the README media after a publish ([cb563e6](https://github.com/NamesMT/home-hosted/commit/cb563e6))

### 🩹 Fixes

- **uis:** Count the DDNS diff, and detach a rebuilt list by rebuilding it ([16de1bd](https://github.com/NamesMT/home-hosted/commit/16de1bd))
- **uis:** A stopped entry's cpu reads unknown, not a measured zero ([ca05918](https://github.com/NamesMT/home-hosted/commit/ca05918))
- **test:** The shared-predicate scan reads every file it claims to ([e075dc8](https://github.com/NamesMT/home-hosted/commit/e075dc8))
- **uis:** A stopped entry's chart breaks, not draws a zero ([3fd04e6](https://github.com/NamesMT/home-hosted/commit/3fd04e6))
- **stock:** Reverting the UI confirms in a popover, not on the next click ([c83a9e6](https://github.com/NamesMT/home-hosted/commit/c83a9e6))
- **uis:** The cpu number and its chart share one scale ([23a3263](https://github.com/NamesMT/home-hosted/commit/23a3263))
- **uis:** An unsampled host shows no reading, on the page as well as the scrape ([6da4eed](https://github.com/NamesMT/home-hosted/commit/6da4eed))
- **stock:** A webhook's removal names its own cost, and the props it was given exist ([5a446be](https://github.com/NamesMT/home-hosted/commit/5a446be))
- **panel:** A switched-off sampler publishes its frame, and the host view is signed whole ([999a3b4](https://github.com/NamesMT/home-hosted/commit/999a3b4))
- **uis:** The load band follows the threshold the panel notifies on ([bb568e7](https://github.com/NamesMT/home-hosted/commit/bb568e7))
- **uis:** Every host band follows the alert it belongs to, not a literal ([194a192](https://github.com/NamesMT/home-hosted/commit/194a192))
- **uis:** A disk is banded against the alert the panel notifies on ([3f8eed2](https://github.com/NamesMT/home-hosted/commit/3f8eed2))
- **uis:** A temperature dial is drawn on the alert, not on 85 ([d1e1647](https://github.com/NamesMT/home-hosted/commit/d1e1647))
- **uis:** The cpu share has one band, not one per UI ([2466eab](https://github.com/NamesMT/home-hosted/commit/2466eab))
- **config:** The files a person writes are read the way their editor saved them ([1a4486d](https://github.com/NamesMT/home-hosted/commit/1a4486d))
- **setup-temp:** A flag the command cannot honour is refused, and clear deletes the helper ([92ddac1](https://github.com/NamesMT/home-hosted/commit/92ddac1))
- **noc-console:** A duration is edited in the unit its floor allows, here too ([d4a0cd1](https://github.com/NamesMT/home-hosted/commit/d4a0cd1))
- **uis:** A cleared seconds box keeps its value, never stores a zero ([b6aacfa](https://github.com/NamesMT/home-hosted/commit/b6aacfa))
- **config:** An env file a Windows editor saved is read, not silently emptied ([c7d66b7](https://github.com/NamesMT/home-hosted/commit/c7d66b7))
- **uis:** A workspace total is a reading of the set, not a zero ([0ac2f8f](https://github.com/NamesMT/home-hosted/commit/0ac2f8f))
- **test:** The one comment reader reads the shapes the corpus writes ([58a0aa6](https://github.com/NamesMT/home-hosted/commit/58a0aa6))
- **test:** A .vue script ends where the script ends, not at a `</script>` in a string ([1b75888](https://github.com/NamesMT/home-hosted/commit/1b75888))
- **test:** A .vue script starts where the open tag ends, not at a `>` in an attribute ([b152eef](https://github.com/NamesMT/home-hosted/commit/b152eef))
- **test:** A matcher reads the construct, not one spelling of it ([05ae5ed](https://github.com/NamesMT/home-hosted/commit/05ae5ed))
- **test:** The refusal scan reads the response, not one English sentence ([7ab9174](https://github.com/NamesMT/home-hosted/commit/7ab9174))
- **noc-console:** The probe latency has one band, not three ([685ec56](https://github.com/NamesMT/home-hosted/commit/685ec56))
- **cli:** Ui-update honours --asset on every path, not just --tag ([ae3075e](https://github.com/NamesMT/home-hosted/commit/ae3075e))
- **cli:** A restore reports the apply's skips, not the dry run's ([59ad924](https://github.com/NamesMT/home-hosted/commit/59ad924))
- **cli:** A refusal is a statement, so its reason survives ([e2722c2](https://github.com/NamesMT/home-hosted/commit/e2722c2))
- **providers:** A persistent stop signals the child when the nanny could not forward ([a4c53db](https://github.com/NamesMT/home-hosted/commit/a4c53db))
- **providers:** An empty argv word is a word, not a terminator ([046edc5](https://github.com/NamesMT/home-hosted/commit/046edc5))
- **providers:** The WSL bridge state is read once, not on every request ([a6ba8ff](https://github.com/NamesMT/home-hosted/commit/a6ba8ff))
- **providers:** A fresh heartbeat is not proof the pid is the nanny ([0fae62c](https://github.com/NamesMT/home-hosted/commit/0fae62c))
- **contracts:** A patch fills no default into a replaced group ([dd11ce1](https://github.com/NamesMT/home-hosted/commit/dd11ce1))
- **cli:** Refuse a flag a command cannot honour, instead of discarding it ([3151d6e](https://github.com/NamesMT/home-hosted/commit/3151d6e))
- **cli:** A failed forced stop is a failure, and follow shows what it was asked for ([4536fdc](https://github.com/NamesMT/home-hosted/commit/4536fdc))
- **api:** Document the bodies the routes actually send ([f14cf8f](https://github.com/NamesMT/home-hosted/commit/f14cf8f))
- **supervisor:** A server is never its own dependency ([8ac4e4f](https://github.com/NamesMT/home-hosted/commit/8ac4e4f))
- **test:** Gate the forced-stop fixture to Linux ([e6a7350](https://github.com/NamesMT/home-hosted/commit/e6a7350))
- **release:** A dry run rehearses the media render, not just its gating ([696c64a](https://github.com/NamesMT/home-hosted/commit/696c64a))

### 💅 Refactors

- **shared:** The route-draft helpers move in, and the exception loses its reason ([87d7e05](https://github.com/NamesMT/home-hosted/commit/87d7e05))
- **shared:** One home for the host alert defaults ([679a598](https://github.com/NamesMT/home-hosted/commit/679a598))
- **stock:** A dial takes a verdict, never a threshold pair ([35ace8c](https://github.com/NamesMT/home-hosted/commit/35ace8c))

### 📖 Documentation

- **media:** Recapture the tour with a real CPU temperature ([a0391f7](https://github.com/NamesMT/home-hosted/commit/a0391f7))
- **agents:** A confirmation names the cost, and a prop it was never given ([0b6f43b](https://github.com/NamesMT/home-hosted/commit/0b6f43b))
- **agentdocs:** The dial no longer carries a threshold pair ([250dc8e](https://github.com/NamesMT/home-hosted/commit/250dc8e))
- Cut AGENTS.md and GOTCHAS back to the guardrails they claim to be ([ee2347d](https://github.com/NamesMT/home-hosted/commit/ee2347d))
- An env var takes `$` as a value, bare as a name ([3877b0c](https://github.com/NamesMT/home-hosted/commit/3877b0c))
- Stop shipping AGENTS.md, and check the links of the docs we keep ([568ccf9](https://github.com/NamesMT/home-hosted/commit/568ccf9))
- **contracts:** Put each doc block back on the declaration it describes ([29935c2](https://github.com/NamesMT/home-hosted/commit/29935c2))
- The 0.11.0 migration, and drop the stale waiting-branches table ([3389ee1](https://github.com/NamesMT/home-hosted/commit/3389ee1))

### ✅ Tests

- **setup-temp:** The WSL2 cases are gated on WSL, not silently passing off it ([4fd2ffb](https://github.com/NamesMT/home-hosted/commit/4fd2ffb))
- **ui:** The armed-button guard reads the shape an author writes, not one spelling ([1600200](https://github.com/NamesMT/home-hosted/commit/1600200))
- **guards:** Four source scans read the shape, not one spelling of it ([8614b60](https://github.com/NamesMT/home-hosted/commit/8614b60))
- **guards:** Seven source scans read through the one comment reader ([fc0d25f](https://github.com/NamesMT/home-hosted/commit/fc0d25f))
- **guards:** The cpu scale scan reads the call, not two literals ([bfa301d](https://github.com/NamesMT/home-hosted/commit/bfa301d))
- **guards:** A template scan reads the region and the tag, not a slice and a spelling ([76360eb](https://github.com/NamesMT/home-hosted/commit/76360eb))
- **guards:** The toast copy scan finds the receiver, not its name ([169b18e](https://github.com/NamesMT/home-hosted/commit/169b18e))
- **guards:** The cpu capacity scan reads the arithmetic, not one floor ([8ebaa38](https://github.com/NamesMT/home-hosted/commit/8ebaa38))
- **guards:** The confirmation scan reads every UI file and every call site ([f5a3dc3](https://github.com/NamesMT/home-hosted/commit/f5a3dc3))
- **guards:** A layout scan reads its element and its classes, not a class string ([18fbdf4](https://github.com/NamesMT/home-hosted/commit/18fbdf4))
- **wsl:** The platform cases are gated, so Linux CI runs the rule ([aaf6f0c](https://github.com/NamesMT/home-hosted/commit/aaf6f0c))

#### ⚠️ Breaking Changes

- **backups:** ⚠️  Move the selection model out of the state frame ([f6ff6ae](https://github.com/NamesMT/home-hosted/commit/f6ff6ae))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.10.3

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.10.2...v0.10.3)

### 🩹 Fixes

- **wsl:** The button downloads the library, and the advice names no stale path ([80c05b3](https://github.com/NamesMT/home-hosted/commit/80c05b3))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.10.2

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.10.1...v0.10.2)

### 🚀 Enhancements

- **setup-temp:** Offer to download LibreHardwareMonitor, into ProgramData ([71f8247](https://github.com/NamesMT/home-hosted/commit/71f8247))
- **uis:** Edit a duration in seconds, not a millisecond count ([bc7aa98](https://github.com/NamesMT/home-hosted/commit/bc7aa98))

### 🩹 Fixes

- **wsl:** The guest path is POSIX, whatever platform builds it ([9fcb6d1](https://github.com/NamesMT/home-hosted/commit/9fcb6d1))

### 💅 Refactors

- **setup-temp:** One flag for three states, and prose a reader can act on ([4bf2b65](https://github.com/NamesMT/home-hosted/commit/4bf2b65))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.10.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.10.0...v0.10.1)

### 🚀 Enhancements

- **cli:** `down --with-persistent`, and the same flag on `restart` ([7de5d37](https://github.com/NamesMT/home-hosted/commit/7de5d37))
- `withPersistent` on the API and in both UIs ([9b6b091](https://github.com/NamesMT/home-hosted/commit/9b6b091))
- **host:** A temperature command, and a one-button WSL2 bridge for it ([c5ad944](https://github.com/NamesMT/home-hosted/commit/c5ad944))

### 🔥 Performance

- **bind:** Cache the host's LAN address instead of enumerating per entry ([41d8f1d](https://github.com/NamesMT/home-hosted/commit/41d8f1d))

### 🩹 Fixes

- **backups:** Lift an older archive's config instead of dropping it ([3372a72](https://github.com/NamesMT/home-hosted/commit/3372a72))
- **cli:** Count the files migrate lifted before saying "nothing to migrate" ([2b20f64](https://github.com/NamesMT/home-hosted/commit/2b20f64))
- **noc-console:** One modal layer, so Escape closes and shortcuts stop ([88ac97b](https://github.com/NamesMT/home-hosted/commit/88ac97b))
- **backups:** A declared path is the capture boundary, and its modes travel ([089972b](https://github.com/NamesMT/home-hosted/commit/089972b))
- **logs:** A retention knob bounds the directory, not a rename loop ([89fe8fd](https://github.com/NamesMT/home-hosted/commit/89fe8fd))
- **docker:** Stopping a compose entry ends its containers, and says so if one stays up ([a2e0189](https://github.com/NamesMT/home-hosted/commit/a2e0189))
- **notifications:** A failed send gives its throttle window back ([c7db513](https://github.com/NamesMT/home-hosted/commit/c7db513))
- **webhook:** A header is a byte string, and its name is case-insensitive ([fbe3870](https://github.com/NamesMT/home-hosted/commit/fbe3870))
- **proxy:** A local-only route is signed by the engine's own CA, not asked of the public CA ([f5e1739](https://github.com/NamesMT/home-hosted/commit/f5e1739))
- **stock:** An action's toast is catalog copy, not a string in a composable ([8e8011e](https://github.com/NamesMT/home-hosted/commit/8e8011e))
- **cli:** A reader that hangs up is done, not a crash ([7a58f22](https://github.com/NamesMT/home-hosted/commit/7a58f22))
- **backup:** A refusal is one message on one stream ([10d84db](https://github.com/NamesMT/home-hosted/commit/10d84db))
- **stock:** A copy on a plain-http LAN origin, and a top bar that fits 320px ([6e0aa16](https://github.com/NamesMT/home-hosted/commit/6e0aa16))
- **logs:** Stream a log download instead of buffering the rotation ([422c8ac](https://github.com/NamesMT/home-hosted/commit/422c8ac))
- **openapi:** A reference page that is not blank without a CDN ([0e76c57](https://github.com/NamesMT/home-hosted/commit/0e76c57))
- **openapi:** Pin the reference's enhancement, and correct what the page claims ([80daa26](https://github.com/NamesMT/home-hosted/commit/80daa26))
- **host:** Read the CPU's temperature, not the hottest peripheral ([d2d61e4](https://github.com/NamesMT/home-hosted/commit/d2d61e4))
- **setup-temp:** Probe the helper before saving the command, not after ([37e12fc](https://github.com/NamesMT/home-hosted/commit/37e12fc))
- **test:** The platform gate's two failures were both real, and both mine ([ce3d245](https://github.com/NamesMT/home-hosted/commit/ce3d245))
- **cli:** A closed reader is not always `EPIPE`, and the macOS gate proved it ([d9b3b66](https://github.com/NamesMT/home-hosted/commit/d9b3b66))
- **test:** The mode round trip is POSIX-only, and Windows has no such bits ([fe51523](https://github.com/NamesMT/home-hosted/commit/fe51523))

### 📖 Documentation

- **proxy:** The engine's own CA installs a root into the host's trust store ([4f6a955](https://github.com/NamesMT/home-hosted/commit/4f6a955))
- **noc-console:** The console is English only, and says so ([9ba2cd2](https://github.com/NamesMT/home-hosted/commit/9ba2cd2))
- Keep the rule inline, the reasoning in `.agentDocs/` ([50a08d4](https://github.com/NamesMT/home-hosted/commit/50a08d4))
- **agentdocs:** What a WSL2 guest can and cannot read for a temperature ([3a7c7c6](https://github.com/NamesMT/home-hosted/commit/3a7c7c6))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.10.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.11...v0.10.0)

### 🚀 Enhancements

- **settings:** Refuse a same-entry edit two clients both made ([a40d3bf](https://github.com/NamesMT/home-hosted/commit/a40d3bf))
- **metrics:** ⚠️  No scrape series promises a counter it is not ([880a43a](https://github.com/NamesMT/home-hosted/commit/880a43a))
- **backup:** `restore --from <path>`, validated through the same gates as an upload ([9d15886](https://github.com/NamesMT/home-hosted/commit/9d15886))
- **metrics:** Sample a compose stack's containers, not its wrapper ([8cd08e0](https://github.com/NamesMT/home-hosted/commit/8cd08e0))
- **supervisor:** Measure and cap a compose entry by its containers ([9061cbd](https://github.com/NamesMT/home-hosted/commit/9061cbd))
- **ui:** Give every control a 24px target, and a real one on touch ([037a5a9](https://github.com/NamesMT/home-hosted/commit/037a5a9))
- **noc-console:** A phone can browse and manage the panel ([3b943be](https://github.com/NamesMT/home-hosted/commit/3b943be))
- **control:** Free a server's port over the local channel ([95e2dd6](https://github.com/NamesMT/home-hosted/commit/95e2dd6))
- **cli:** `free-port`, and `start --free-port` ([16894ee](https://github.com/NamesMT/home-hosted/commit/16894ee))

### 🩹 Fixes

- **auth:** Clearing the password needs a session, not just a token ([0dba46b](https://github.com/NamesMT/home-hosted/commit/0dba46b))
- **auth:** ⚠️  A token cannot end up holding the panel ([3424a00](https://github.com/NamesMT/home-hosted/commit/3424a00))
- **docker:** The panel's environment is not the entry's, and no reading is no zero ([13bfd3e](https://github.com/NamesMT/home-hosted/commit/13bfd3e))
- **cli:** A bad --from path is a file problem, not a scope problem ([09d9dce](https://github.com/NamesMT/home-hosted/commit/09d9dce))
- **ui:** A file input is two targets, and the button was under the floor ([3c42c6b](https://github.com/NamesMT/home-hosted/commit/3c42c6b))
- **release:** ⚠️  The migration reaches the release body, not just git ([9632e8a](https://github.com/NamesMT/home-hosted/commit/9632e8a))

### 📖 Documentation

- **servers:** A compose entry's cpu and rss are the compose process ([05bc725](https://github.com/NamesMT/home-hosted/commit/05bc725))
- Say what a compose entry's CPU and RSS are now ([2df485c](https://github.com/NamesMT/home-hosted/commit/2df485c))
- **ui:** A phone is a client, and a scan reads a rule, not a comment ([95f8e5e](https://github.com/NamesMT/home-hosted/commit/95f8e5e))
- Cut what repeated a fact already stated elsewhere ([256feeb](https://github.com/NamesMT/home-hosted/commit/256feeb))
- **media:** Regenerate the tour, and fix the script that could no longer run ([8d32819](https://github.com/NamesMT/home-hosted/commit/8d32819))
- **readme:** Make Security readable, and say what actually bites ([7c38f1a](https://github.com/NamesMT/home-hosted/commit/7c38f1a))
- **readme:** Make Backups skimmable, and tighten the two densest sections ([0c0f18c](https://github.com/NamesMT/home-hosted/commit/0c0f18c))
- **servers:** There is no `free-port` command, and say what to call instead ([56b700e](https://github.com/NamesMT/home-hosted/commit/56b700e))
- `free-port` exists now, in both the CLI table and the docker paragraph ([efd9571](https://github.com/NamesMT/home-hosted/commit/efd9571))

### ✅ Tests

- **settings:** Pin the same-destination clash at the save boundary ([ba4a9aa](https://github.com/NamesMT/home-hosted/commit/ba4a9aa))

#### ⚠️ Breaking Changes

- **metrics:** ⚠️  No scrape series promises a counter it is not ([880a43a](https://github.com/NamesMT/home-hosted/commit/880a43a))
- **auth:** ⚠️  A token cannot end up holding the panel ([3424a00](https://github.com/NamesMT/home-hosted/commit/3424a00))
- **release:** ⚠️  The migration reaches the release body, not just git ([9632e8a](https://github.com/NamesMT/home-hosted/commit/9632e8a))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.9.11

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.10...v0.9.11)

### 🩹 Fixes

- **supervisor:** A port held by another workspace is the panel's, not a stranger ([fa0aa91](https://github.com/NamesMT/home-hosted/commit/fa0aa91))
- **ui:** A cross-workspace activity feed names the workspace ([17e1d84](https://github.com/NamesMT/home-hosted/commit/17e1d84))
- **settings:** A replaced list survives a save from another client ([b95a326](https://github.com/NamesMT/home-hosted/commit/b95a326))
- **supervisor:** A stopped entry no longer claims how long it was unhealthy ([7d0f295](https://github.com/NamesMT/home-hosted/commit/7d0f295))
- **supervisor:** An exit ends the health streak of the process it ends ([14bf49e](https://github.com/NamesMT/home-hosted/commit/14bf49e))
- **ui:** A duration is shown only while its verdict holds ([7b8670b](https://github.com/NamesMT/home-hosted/commit/7b8670b))
- **test:** The health guards must run on more than the author's platform ([a4cb7df](https://github.com/NamesMT/home-hosted/commit/a4cb7df))
- **supervisor:** A stopped adopted entry no longer reports a dead process's numbers ([8db511b](https://github.com/NamesMT/home-hosted/commit/8db511b))
- **ui:** A reading is shown only while its process is running ([0f3e4ed](https://github.com/NamesMT/home-hosted/commit/0f3e4ed))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.9.10

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.9...v0.9.10)

### 🩹 Fixes

- **cli:** A refused restore exits non-zero instead of "restored 0 items" ([dfc2cf4](https://github.com/NamesMT/home-hosted/commit/dfc2cf4))
- **servers:** A missing working directory no longer reads as a missing program ([97db044](https://github.com/NamesMT/home-hosted/commit/97db044))
- **config:** A hand-written servers file says run migrate, not "reinstall" ([5e92629](https://github.com/NamesMT/home-hosted/commit/5e92629))
- **stock:** A stopped entry's detail page says "not running", not "collecting…" ([b14dc3f](https://github.com/NamesMT/home-hosted/commit/b14dc3f))
- **stock:** A disabled server says why its buttons do nothing ([0144643](https://github.com/NamesMT/home-hosted/commit/0144643))
- **dev:** Proxy /healthz and /openapi, which the UI contract promises same-origin ([c276986](https://github.com/NamesMT/home-hosted/commit/c276986))
- **config:** Read a hand-edited file with the BOM Windows editors write ([ea194b1](https://github.com/NamesMT/home-hosted/commit/ea194b1))
- **servers:** A Windows entry resolves to a shim, never the POSIX script beside it ([d37f62f](https://github.com/NamesMT/home-hosted/commit/d37f62f))
- **init:** Quote the cd it prints, so a path with a space in it works ([1dee25d](https://github.com/NamesMT/home-hosted/commit/1dee25d))
- **servers:** A pasted command line names the field to split, not a missing program ([75b7ba7](https://github.com/NamesMT/home-hosted/commit/75b7ba7))
- **ui:** A refused start shows the panel's sentence, not "request failed with 409" ([c1bd1cb](https://github.com/NamesMT/home-hosted/commit/c1bd1cb))
- **test:** A Windows dependency fixture must look like one npm writes ([270e447](https://github.com/NamesMT/home-hosted/commit/270e447))

### 📖 Documentation

- **backups:** What a restore does when it cannot do what you asked ([3412c28](https://github.com/NamesMT/home-hosted/commit/3412c28))
- **deploy:** A systemd unit needs WorkingDirectory, or relative paths resolve to / ([0ea4965](https://github.com/NamesMT/home-hosted/commit/0ea4965))
- **agents:** Name the cause the fix follows, not the code path's ([ef4db1c](https://github.com/NamesMT/home-hosted/commit/ef4db1c))
- **agents:** A card and its detail page answer the same question ([b2d965a](https://github.com/NamesMT/home-hosted/commit/b2d965a))
- **agents:** Decide a cross-platform fact in one helper, not at the call site ([d5d3533](https://github.com/NamesMT/home-hosted/commit/d5d3533))
- **servers:** Command is a program, not a command line ([f864c97](https://github.com/NamesMT/home-hosted/commit/f864c97))
- **agents:** A docstring naming a misreading is a claim to test; one reader per envelope ([88495b9](https://github.com/NamesMT/home-hosted/commit/88495b9))
- **gotchas:** The three causes of one ENOENT, and the two API error envelopes ([2428b14](https://github.com/NamesMT/home-hosted/commit/2428b14))

### ❤️ Contributors

- NamesMT

## v0.9.9

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.8...v0.9.9)

### 🩹 Fixes

- **backups:** A restore can say what to leave out, over HTTP too ([69dbdcc](https://github.com/NamesMT/home-hosted/commit/69dbdcc))
- **openapi:** The restore route declares the body it reads ([093d588](https://github.com/NamesMT/home-hosted/commit/093d588))
- **ui:** The workspace switcher speaks the reader's language ([03a952c](https://github.com/NamesMT/home-hosted/commit/03a952c))
- **ui:** The workspace menu shows where the keyboard is ([b3edee6](https://github.com/NamesMT/home-hosted/commit/b3edee6))
- **ui:** The panel fits a phone ([d99cce8](https://github.com/NamesMT/home-hosted/commit/d99cce8))
- **ui:** Give the small icon controls a thumb-sized target ([55a632e](https://github.com/NamesMT/home-hosted/commit/55a632e))
- **auth:** A panel in constant use no longer signs its owner out ([1795ab9](https://github.com/NamesMT/home-hosted/commit/1795ab9))
- **ui:** The login page says how long a sign-in really lasts ([975706a](https://github.com/NamesMT/home-hosted/commit/975706a))
- **metrics:** Publish the host CPU share, and no reading where there is none ([4407c2f](https://github.com/NamesMT/home-hosted/commit/4407c2f))
- **notifications:** An unset header placeholder is reported, not sent ([0531bfa](https://github.com/NamesMT/home-hosted/commit/0531bfa))
- **notifications:** Name the transport that failed, not always Telegram ([c58f301](https://github.com/NamesMT/home-hosted/commit/c58f301))

### 📖 Documentation

- What a session and a token actually guarantee ([f97c261](https://github.com/NamesMT/home-hosted/commit/f97c261))
- **metrics:** Point the restarts note at the README, not a gitignored ledger ([985d2c3](https://github.com/NamesMT/home-hosted/commit/985d2c3))

### ✅ Tests

- **ui:** Fail on copy that never reached the catalog ([e14c31b](https://github.com/NamesMT/home-hosted/commit/e14c31b))
- **ui:** Fail on the two layout shapes that broke the narrow layout ([9352d26](https://github.com/NamesMT/home-hosted/commit/9352d26))

### ❤️ Contributors

- NamesMT

## v0.9.8

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.7...v0.9.8)

### 🚀 Enhancements

- **cli:** --exclude, and a plan that says what a row is ([da08671](https://github.com/NamesMT/home-hosted/commit/da08671))
- **host:** Report cpu utilisation, not only the load average ([037e19a](https://github.com/NamesMT/home-hosted/commit/037e19a))
- **backups:** An automatic archive can carry a chosen scope ([776730b](https://github.com/NamesMT/home-hosted/commit/776730b))
- **backups:** A scheduled pass reads the scope, and a typo is refused on write ([cbf2233](https://github.com/NamesMT/home-hosted/commit/cbf2233))
- **uis:** Choose what an automatic backup contains ([47564fc](https://github.com/NamesMT/home-hosted/commit/47564fc))
- **backups:** An HTTP create can say what to leave out ([8d9aa31](https://github.com/NamesMT/home-hosted/commit/8d9aa31))

### 🩹 Fixes

- **cli:** The plan listed a leaf the archive left out ([933043a](https://github.com/NamesMT/home-hosted/commit/933043a))
- **backups:** An exclusion now holds on every path, and a typo is refused ([ce50ff4](https://github.com/NamesMT/home-hosted/commit/ce50ff4))
- **cli:** The id list had two implementations, and only one of them grew leaves ([ab7cb8c](https://github.com/NamesMT/home-hosted/commit/ab7cb8c))
- **cli:** One plan renderer, one note vocabulary, and a restore that lists its archive ([74c3a5c](https://github.com/NamesMT/home-hosted/commit/74c3a5c))
- **test:** Spawn the CLI through node, so Windows can run it ([4d80a5b](https://github.com/NamesMT/home-hosted/commit/4d80a5b))
- **test:** A nested worktree is not a second test suite ([9f65cee](https://github.com/NamesMT/home-hosted/commit/9f65cee))
- **proc:** A tree's CPU is an interval per pid, not a difference of two sums ([d681e11](https://github.com/NamesMT/home-hosted/commit/d681e11))
- **uis:** Show CPU as a percentage, and keep load a count ([584ee71](https://github.com/NamesMT/home-hosted/commit/584ee71))
- **ci:** Gate every cross-platform step on the dispatched platform ([c08eb01](https://github.com/NamesMT/home-hosted/commit/c08eb01))
- **noc-console:** An unrelated save no longer rewrites the backup interval ([611874e](https://github.com/NamesMT/home-hosted/commit/611874e))

### 📖 Documentation

- **host:** Record the three CPU units, and the tree-sum trap ([f41bc20](https://github.com/NamesMT/home-hosted/commit/f41bc20))
- **backups:** What an automatic backup contains, and the two traps behind it ([f1cf37c](https://github.com/NamesMT/home-hosted/commit/f1cf37c))

### ✅ Tests

- **noc-console:** Pin the scope summary and the schedule patch ([a771843](https://github.com/NamesMT/home-hosted/commit/a771843))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.9.7

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.6...v0.9.7)

### 🚀 Enhancements

- **backups:** Let an entry dump itself before a backup, and load after a restore ([1a3ae88](https://github.com/NamesMT/home-hosted/commit/1a3ae88))
- **cli:** ⚠️  Drop `--config`, so a workspace's servers file has one home ([9cc8e03](https://github.com/NamesMT/home-hosted/commit/9cc8e03))
- Dump/load hooks get a UI, and the load moves to the entry's start ([b110f2a](https://github.com/NamesMT/home-hosted/commit/b110f2a))
- **release:** Let a breaking change ride a patch, when asked for by name ([be7a3d4](https://github.com/NamesMT/home-hosted/commit/be7a3d4))

### 🩹 Fixes

- **backups:** The staged load was recorded where nothing would read it ([89ba86a](https://github.com/NamesMT/home-hosted/commit/89ba86a))

#### ⚠️ Breaking Changes

- **cli:** ⚠️  Drop `--config`, so a workspace's servers file has one home ([9cc8e03](https://github.com/NamesMT/home-hosted/commit/9cc8e03))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.9.6

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.5...v0.9.6)

### 🚀 Enhancements

- **cli:** Backup plans first, and an empty --include is refused ([c7e3f65](https://github.com/NamesMT/home-hosted/commit/c7e3f65))
- **cli:** Backup works while the panel is stopped ([bf8d15f](https://github.com/NamesMT/home-hosted/commit/bf8d15f))

### 🩹 Fixes

- The shorthand scripts chained a command that does not exist ([7bd5306](https://github.com/NamesMT/home-hosted/commit/7bd5306))
- **cli:** A backup scope is required, not assumed ([20eb0bd](https://github.com/NamesMT/home-hosted/commit/20eb0bd))
- **cli:** The offline path diverged from the panel, and the lock was stealable ([044b3fd](https://github.com/NamesMT/home-hosted/commit/044b3fd))
- **backups:** One restore lock, taken where every caller passes ([b5b5ce2](https://github.com/NamesMT/home-hosted/commit/b5b5ce2))

### 📖 Documentation

- Say what the offline path cannot know ([528b7b9](https://github.com/NamesMT/home-hosted/commit/528b7b9))
- The restore lock is the service's, so the panel's restore has it too ([fc3e1e5](https://github.com/NamesMT/home-hosted/commit/fc3e1e5))

### 🏡 Chore

- Dev scripts keep state in the repo, and `cli` runs anything ([6ac4eb5](https://github.com/NamesMT/home-hosted/commit/6ac4eb5))
- Drop an export nothing calls ([c4bc1d5](https://github.com/NamesMT/home-hosted/commit/c4bc1d5))

### ✅ Tests

- **lock:** Assert the rule, not the platform ([c476ca0](https://github.com/NamesMT/home-hosted/commit/c476ca0))

### ❤️ Contributors

- NamesMT

## v0.9.5

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.4...v0.9.5)

### 🚀 Enhancements

- **cli:** Backup list, create and restore ([b4585f4](https://github.com/NamesMT/home-hosted/commit/b4585f4))

### 🩹 Fixes

- **ports:** Probe before saying nothing is listening ([79d6c6c](https://github.com/NamesMT/home-hosted/commit/79d6c6c))
- **proxy:** One derivation for the applied record, and no URL for an unbound port ([1ab4407](https://github.com/NamesMT/home-hosted/commit/1ab4407))
- **proxy:** A revert left the applied record describing the revision it left ([75c77b0](https://github.com/NamesMT/home-hosted/commit/75c77b0))

### ✅ Tests

- **proxy:** Drive start() through its call site, not the helper ([132943c](https://github.com/NamesMT/home-hosted/commit/132943c))
- **supervisor:** Seed the give-up flag instead of racing for it ([67c9964](https://github.com/NamesMT/home-hosted/commit/67c9964))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.9.4

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.2...v0.9.4)

### 🚀 Enhancements

- **openapi:** A spec a client generator can actually use ([9f39ecc](https://github.com/NamesMT/home-hosted/commit/9f39ecc))
- **api:** `PUT /api/servers/:id` is create-or-replace ([3858ad4](https://github.com/NamesMT/home-hosted/commit/3858ad4))
- **servers:** A process no entry owns is listed, and can be stopped ([4520ff1](https://github.com/NamesMT/home-hosted/commit/4520ff1))
- **stock:** The first run asks what you want to run ([bf24cdb](https://github.com/NamesMT/home-hosted/commit/bf24cdb))
- **stock:** Jellyfin, Gitea (rootless) and MongoDB presets ([8c5c881](https://github.com/NamesMT/home-hosted/commit/8c5c881))

### 🩹 Fixes

- **backups:** Restore a multi-workspace archive onto a blank host ([38027d2](https://github.com/NamesMT/home-hosted/commit/38027d2))
- An API typo answered the SPA, and dependsOn never waited ([6524271](https://github.com/NamesMT/home-hosted/commit/6524271))
- A restore under a running server now says so, and /healthz sees every crash ([6506d2f](https://github.com/NamesMT/home-hosted/commit/6506d2f))
- **auth:** A password changed by another process now signs sessions out ([f18e323](https://github.com/NamesMT/home-hosted/commit/f18e323))
- **logs:** The line ring also caps total size, not only line count ([2532bfc](https://github.com/NamesMT/home-hosted/commit/2532bfc))
- **supervisor:** A dead entry no longer keeps its last healthy verdict ([969c8c0](https://github.com/NamesMT/home-hosted/commit/969c8c0))
- **stock:** The first run has a button, and the errors land where you look ([31a4b87](https://github.com/NamesMT/home-hosted/commit/31a4b87))
- **supervisor:** A health force-restart is bounded, like a crash ([bae2bf8](https://github.com/NamesMT/home-hosted/commit/bae2bf8))
- **stock:** Every preset takes its port from the form ([acd3be9](https://github.com/NamesMT/home-hosted/commit/acd3be9))
- **stock:** A server card opened the global overview instead of its detail page ([9d65ad8](https://github.com/NamesMT/home-hosted/commit/9d65ad8))
- Two P0s from the QA review, and the guards that should have caught them ([e3355fe](https://github.com/NamesMT/home-hosted/commit/e3355fe))
- **api:** The orphan stop route declares a 409 it could not reach ([9d6cccf](https://github.com/NamesMT/home-hosted/commit/9d6cccf))
- **ports:** A docker-published port looked like nothing was listening ([a859fe8](https://github.com/NamesMT/home-hosted/commit/a859fe8))
- **ports:** Free a docker-held port by stopping the container, not by telling the user to ([091a929](https://github.com/NamesMT/home-hosted/commit/091a929))
- **proxy:** The port preflight could not see its own engine ([9ac896d](https://github.com/NamesMT/home-hosted/commit/9ac896d))
- **proxy:** The catch-all page echoed a host it could not escape ([788d20c](https://github.com/NamesMT/home-hosted/commit/788d20c))
- **proxy:** Three holes QA found in the preflight fix ([432d3b8](https://github.com/NamesMT/home-hosted/commit/432d3b8))
- **proxy:** A stopped server froze the whole proxy config ([21b56cc](https://github.com/NamesMT/home-hosted/commit/21b56cc))
- **supervisor:** Three regressions where a later commit half-undid an earlier one ([8934a60](https://github.com/NamesMT/home-hosted/commit/8934a60))
- **archive:** A path is not a password rejection ([f2342f0](https://github.com/NamesMT/home-hosted/commit/f2342f0))
- Four P1s from the session-wide QA review ([5179472](https://github.com/NamesMT/home-hosted/commit/5179472))

### 📖 Documentation

- Qualify the ui.json paths ([c50b3be](https://github.com/NamesMT/home-hosted/commit/c50b3be))
- **stock:** The form said placeholders were for arguments only ([4c4768a](https://github.com/NamesMT/home-hosted/commit/4c4768a))
- Trim the comments that argued for their own change ([a58a139](https://github.com/NamesMT/home-hosted/commit/a58a139))
- Drop the "no special treatment" claims that presets made untrue ([6ea5cb2](https://github.com/NamesMT/home-hosted/commit/6ea5cb2))

### ✅ Tests

- **ports:** The docker shim cannot run on Windows ([8e38ce0](https://github.com/NamesMT/home-hosted/commit/8e38ce0))

### ❤️ Contributors

- NamesMT

## v0.9.2

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.1...v0.9.2)

### ✅ Tests

- **noc-console:** A destructive plain button cannot skip its confirmation ([3f14081](https://github.com/NamesMT/home-hosted/commit/3f14081))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.9.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.9.0...v0.9.1)

### 🩹 Fixes

- A newer panel's additive field no longer blanks the app ([31e8ad8](https://github.com/NamesMT/home-hosted/commit/31e8ad8))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.9.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.8.3...v0.9.0)

### 🚀 Enhancements

- **backups:** Write one on a schedule, with its own retention ([10a456a](https://github.com/NamesMT/home-hosted/commit/10a456a))
- **notifications:** Webhooks, a list of general outbound targets ([18fe7f4](https://github.com/NamesMT/home-hosted/commit/18fe7f4))
- **dev:** Seed the dev panel's password as `dev` ([b887386](https://github.com/NamesMT/home-hosted/commit/b887386))
- **notifications:** ⚠️  One destination list, with shared defaults to inherit ([c0e10e2](https://github.com/NamesMT/home-hosted/commit/c0e10e2))

### 🩹 Fixes

- **supervisor:** A removed entry's state file is not written back by its exit ([95ae151](https://github.com/NamesMT/home-hosted/commit/95ae151))
- **health:** Probe a TLS backend over https, not only http ([dfba82f](https://github.com/NamesMT/home-hosted/commit/dfba82f))
- **media:** Render from a workspace-era home, and load Chromium on demand ([0aafab1](https://github.com/NamesMT/home-hosted/commit/0aafab1))
- The review found a hang, an unbounded body, and five smaller defects ([25cdebc](https://github.com/NamesMT/home-hosted/commit/25cdebc))
- **stock:** The webhook header field is a textarea, not a text input ([6487d5f](https://github.com/NamesMT/home-hosted/commit/6487d5f))
- **dev:** Never inherit the state directory, and refuse the real one ([9956596](https://github.com/NamesMT/home-hosted/commit/9956596))
- **stock:** The Notifications section rendered as an empty heading ([1bec5a5](https://github.com/NamesMT/home-hosted/commit/1bec5a5))
- **stock:** An inheriting destination no longer echoes the general policy ([d666b04](https://github.com/NamesMT/home-hosted/commit/d666b04))
- **notifications:** A one-toggle save no longer resets the general block ([ecb3916](https://github.com/NamesMT/home-hosted/commit/ecb3916))
- The remaining QA review findings ([7e8d6cb](https://github.com/NamesMT/home-hosted/commit/7e8d6cb))

### 💅 Refactors

- **stock:** Swap the deprecated lucide-vue-next for @lucide/vue ([f31cc36](https://github.com/NamesMT/home-hosted/commit/f31cc36))
- **uis:** Stop committing the build's tag and build time ([d3c1389](https://github.com/NamesMT/home-hosted/commit/d3c1389))

### 📖 Documentation

- The catalog source is the sheets, and name every script ([1897963](https://github.com/NamesMT/home-hosted/commit/1897963))
- A destination list, and the general block it inherits from ([20ec4ef](https://github.com/NamesMT/home-hosted/commit/20ec4ef))
- The README's notifications section names the destinations list ([84f2812](https://github.com/NamesMT/home-hosted/commit/84f2812))

### ✅ Tests

- **stock:** Mount the notifications components, and lint undefined ones ([d224c81](https://github.com/NamesMT/home-hosted/commit/d224c81))

#### ⚠️ Breaking Changes

- **notifications:** ⚠️  One destination list, with shared defaults to inherit ([c0e10e2](https://github.com/NamesMT/home-hosted/commit/c0e10e2))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.8.3

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.8.2...v0.8.3)

### 🚀 Enhancements

- **config:** Describe the parts of a secrets file ([b0cd0a9](https://github.com/NamesMT/home-hosted/commit/b0cd0a9))
- **backups:** Select each secret, and stamp the archive ([5b8b7ad](https://github.com/NamesMT/home-hosted/commit/5b8b7ad))
- **api:** Attribute a start, and see an unhealthy server in /healthz ([8ca46cb](https://github.com/NamesMT/home-hosted/commit/8ca46cb))
- **uis:** Pick a secret in the backup dialog, and ship a favicon ([457f84e](https://github.com/NamesMT/home-hosted/commit/457f84e))
- **brand:** Add the mark, the icons and the social preview ([8617f8f](https://github.com/NamesMT/home-hosted/commit/8617f8f))

### 🩹 Fixes

- **supervisor:** Adopt a surviving child instead of duplicating it ([e2d3f5d](https://github.com/NamesMT/home-hosted/commit/e2d3f5d))
- **brand:** Generate the social banner from measured text ([58e7d02](https://github.com/NamesMT/home-hosted/commit/58e7d02))
- **brand:** Retag the banner as Supervision, Backups, DDNS, Reverse Proxy ([65ffee0](https://github.com/NamesMT/home-hosted/commit/65ffee0))
- **test:** The portless regression test only knew the adopting platform ([cb84a21](https://github.com/NamesMT/home-hosted/commit/cb84a21))

### 💅 Refactors

- **brand:** Move the assets under docs/branding ([7ffa5dd](https://github.com/NamesMT/home-hosted/commit/7ffa5dd))
- **uis:** One source for the favicon, not a copy per UI ([94e39ca](https://github.com/NamesMT/home-hosted/commit/94e39ca))

### 📖 Documentation

- The portless adoption rule, the persisted budget and the start actor ([def0003](https://github.com/NamesMT/home-hosted/commit/def0003))
- Show the brand in the README, and cut the restatement ([d1b4bb9](https://github.com/NamesMT/home-hosted/commit/d1b4bb9))

### ❤️ Contributors

- NamesMT

## v0.8.2

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.8.1...v0.8.2)

### 🩹 Fixes

- **stock:** Translate the panel's own backup labels and notes ([04f2ea5](https://github.com/NamesMT/home-hosted/commit/04f2ea5))
- **pkg:** Never generate locales from a hook the tarball cannot satisfy ([0b0589d](https://github.com/NamesMT/home-hosted/commit/0b0589d))
- **hooks:** A UI's README is not part of the asset it ships ([59a9ab2](https://github.com/NamesMT/home-hosted/commit/59a9ab2))

### 💅 Refactors

- **stock:** One CSV per UI as the source of truth for its strings ([d041af3](https://github.com/NamesMT/home-hosted/commit/d041af3))
- **stock:** Shard the string sheets by key prefix ([24f8a74](https://github.com/NamesMT/home-hosted/commit/24f8a74))
- **stock:** Panel merges classes through the shared cn helper ([b247ddc](https://github.com/NamesMT/home-hosted/commit/b247ddc))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.8.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.8.0...v0.8.1)

### 🚀 Enhancements

- **stock:** Nine languages, with a picker on login and in settings ([0bbfa57](https://github.com/NamesMT/home-hosted/commit/0bbfa57))

### 📖 Documentation

- **changelog:** The 0.8.0 upgrade instructions, which the changelog cannot derive ([cc51f60](https://github.com/NamesMT/home-hosted/commit/cc51f60))
- **agents:** Bound code-comment length, not just its topic ([a407f10](https://github.com/NamesMT/home-hosted/commit/a407f10))
- Re-baseline agent docs; move Releasing to .agentDocs; drop skeleton ([8d5d4e7](https://github.com/NamesMT/home-hosted/commit/8d5d4e7))
- **README:** Expand interesting resources by default ([28f5ad8](https://github.com/NamesMT/home-hosted/commit/28f5ad8))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))
- Trung Dang ([@NamesMT](https://github.com/NamesMT))

## v0.8.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.21...v0.8.0)

### ⚠️ Upgrading to 0.8.0

**Coming from 0.6.x? Install the latest 0.7.x and run it once before installing 0.8.0.** 0.7.0 moved
all state from `$HHOSTED_HOME` itself into `$HHOSTED_HOME/.hh`, splitting the old all-in-one
`servers.config.json` into global settings, a `default` workspace, and that workspace's servers — and
it did the move automatically on its first run. 0.8.0 drops that relocation, so a home still on the
0.6.x layout is **refused**: `up` stops and names the file it found, rather than starting against an
empty state directory beside a config it never opened. Nothing is changed or deleted by the refusal,
so the 0.7.x step can be taken at any time.

Already on 0.7.x? Nothing to do — state is where 0.8.0 looks for it.

The other breaking changes:

- **DDNS credentials** stored by a release that did not record their provider no longer read; that
  account reports no credentials. Re-enter them in **Workspace Settings → Dynamic DNS**. Sealed
  entries, and entries written by 0.7.x, are unaffected.
- **A pre-0.7 URL** (`/servers`, `/logs`, `/settings`, `/global`, `/global-settings`, or noc-console's
  `/vitals`) now opens the panel-wide overview instead of that workspace's page — re-bookmark the
  `/w/<workspaceId>/…` URL.
- **A reverse-proxy engine installed by ≤0.7.x** reports `source: custom` and no version until it is
  reinstalled, because `engine.json` no longer carries the checksum field that release wrote. The
  binary still runs; only the reported version is affected.
- **A corrupt `.control-secrets.json`** now stops the panel instead of being replaced. It was
  previously read as a first boot, so the default password written on an empty store silently
  destroyed the password hash, the API token and the Telegram and DDNS credentials.

### 🚀 Enhancements

- **layout:** ⚠️  Drop the pre-workspace state relocation, and refuse that home ([47d495e](https://github.com/NamesMT/home-hosted/commit/47d495e))
- **ui:** ⚠️  Drop the pre-workspace route shims in both UIs ([066e5c6](https://github.com/NamesMT/home-hosted/commit/066e5c6))

### 🩹 Fixes

- **config:** ⚠️  A secrets file that cannot be read is not an empty one ([9453b9e](https://github.com/NamesMT/home-hosted/commit/9453b9e))

### 💅 Refactors

- **proxy:** ⚠️  Stop migrating the legacy engine.json checksum ([d6d3f79](https://github.com/NamesMT/home-hosted/commit/d6d3f79))
- **config:** Read a config's schema stamp in one place ([821ccd9](https://github.com/NamesMT/home-hosted/commit/821ccd9))
- One implementation for the shapes written twice ([41a918e](https://github.com/NamesMT/home-hosted/commit/41a918e))
- Render a caught error in one place ([c187be6](https://github.com/NamesMT/home-hosted/commit/c187be6))
- **ddns:** One result for the write six providers end with ([a7bf219](https://github.com/NamesMT/home-hosted/commit/a7bf219))
- **contracts:** Drop 18 type aliases nothing reads ([24b035c](https://github.com/NamesMT/home-hosted/commit/24b035c))
- **ui:** One settings shell for the two stock settings pages ([a13901c](https://github.com/NamesMT/home-hosted/commit/a13901c))
- **noc-console:** One server form for the add dialog and the config page ([3d3c05d](https://github.com/NamesMT/home-hosted/commit/3d3c05d))
- **ui:** Share the server form's textarea round-trips ([f7166c9](https://github.com/NamesMT/home-hosted/commit/f7166c9))

### 📖 Documentation

- The state layout no longer relocates a 0.6.x home ([65221a5](https://github.com/NamesMT/home-hosted/commit/65221a5))
- The shared modules this release added, and what they replaced ([e74552d](https://github.com/NamesMT/home-hosted/commit/e74552d))

### ✅ Tests

- **dependency-hint:** Point the noc-console case at the field catalogue ([93de382](https://github.com/NamesMT/home-hosted/commit/93de382))

#### ⚠️ Breaking Changes

- **layout:** ⚠️  Drop the pre-workspace state relocation, and refuse that home ([47d495e](https://github.com/NamesMT/home-hosted/commit/47d495e))
- **ui:** ⚠️  Drop the pre-workspace route shims in both UIs ([066e5c6](https://github.com/NamesMT/home-hosted/commit/066e5c6))
- **config:** ⚠️  A secrets file that cannot be read is not an empty one ([9453b9e](https://github.com/NamesMT/home-hosted/commit/9453b9e))
- **proxy:** ⚠️  Stop migrating the legacy engine.json checksum ([d6d3f79](https://github.com/NamesMT/home-hosted/commit/d6d3f79))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.21

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.20...v0.7.21)

### 🩹 Fixes

- **contracts:** Let serverPatchSchema clear a label with null ([1681a62](https://github.com/NamesMT/home-hosted/commit/1681a62))
- **proxy:** Ask who a pid is before a stop signals it ([907835d](https://github.com/NamesMT/home-hosted/commit/907835d))
- **process:** One liveness predicate, not a second that reads EPERM as gone ([497302c](https://github.com/NamesMT/home-hosted/commit/497302c))
- **logs:** A delete must drop the unflushed batch too ([39b89f3](https://github.com/NamesMT/home-hosted/commit/39b89f3))
- **supervisor:** A removed server's stop must not recreate what removal reclaimed ([7e3d02a](https://github.com/NamesMT/home-hosted/commit/7e3d02a))

### ✅ Tests

- **cli:** Skip the Windows log-permission case instead of returning early ([6a11139](https://github.com/NamesMT/home-hosted/commit/6a11139))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.20

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.19...v0.7.20)

### 🩹 Fixes

- **cli:** Stop trusting a stale run.json when its pid has been recycled ([4463e20](https://github.com/NamesMT/home-hosted/commit/4463e20))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.19

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.18...v0.7.19)

### 🩹 Fixes

- **ui:** The open-server link pointed into a LAN the viewer is not on ([8380a7e](https://github.com/NamesMT/home-hosted/commit/8380a7e))

### ✅ Tests

- **release:** Stop the version guard's test asserting against live repo state ([6a9364a](https://github.com/NamesMT/home-hosted/commit/6a9364a))
- **cli:** Stop four panel boots fighting over hardcoded ports ([1b120f6](https://github.com/NamesMT/home-hosted/commit/1b120f6))
- Close the guards that let real bugs through, and drop what could not fail ([0ae67d8](https://github.com/NamesMT/home-hosted/commit/0ae67d8))
- **host:** Skip the headerless page-size case on Windows instead of passing it ([9f8a30d](https://github.com/NamesMT/home-hosted/commit/9f8a30d))

### ❤️ Contributors

- NamesMT

## v0.7.18

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.17...v0.7.18)

### 🚀 Enhancements

- **stock:** Filter the Logs page to one stream ([6558aa6](https://github.com/NamesMT/home-hosted/commit/6558aa6))
- **stock:** Search the Logs page ([42f4cdb](https://github.com/NamesMT/home-hosted/commit/42f4cdb))
- **cli:** Print the per-server log directory in `status`, and align its labels ([94b8608](https://github.com/NamesMT/home-hosted/commit/94b8608))
- **cli:** Make `logs --follow --json` emit JSON instead of ignoring the flag ([04af855](https://github.com/NamesMT/home-hosted/commit/04af855))
- **servers:** Explain an exit code an operator would have to look up ([70ce2ed](https://github.com/NamesMT/home-hosted/commit/70ce2ed))
- **cli:** Name the process holding the control port, instead of asking about it ([b84eb9c](https://github.com/NamesMT/home-hosted/commit/b84eb9c))
- **cli:** Name the per-server log convention in `status` ([5230401](https://github.com/NamesMT/home-hosted/commit/5230401))
- **cli:** Name the command a typo meant ([669d99f](https://github.com/NamesMT/home-hosted/commit/669d99f))
- **cli:** Name the option a typo meant, with a bound that rejects a shared prefix ([760dbc2](https://github.com/NamesMT/home-hosted/commit/760dbc2))
- **cli:** Tell a never-initialised home apart from a stopped one ([4d31540](https://github.com/NamesMT/home-hosted/commit/4d31540))
- **ddns:** Say at runtime that the built-in sealing key is in use ([1790b19](https://github.com/NamesMT/home-hosted/commit/1790b19))
- **stock:** Say what a destructive confirmation destroys ([bb0c95e](https://github.com/NamesMT/home-hosted/commit/bb0c95e))
- **ui:** Warn about a HEAD body check where the field is set, not only in settings ([153615b](https://github.com/NamesMT/home-hosted/commit/153615b))
- **auth:** Offer the middle trustProxy setting the warning already recommended ([3232d49](https://github.com/NamesMT/home-hosted/commit/3232d49))

### 🔥 Performance

- **proxy:** Memoise the certificate-failure log, read once per route per frame ([358a95d](https://github.com/NamesMT/home-hosted/commit/358a95d))
- **cli:** Import the daemon graph only when `up` actually runs one ([207067a](https://github.com/NamesMT/home-hosted/commit/207067a))
- **api:** Stream a backup download instead of buffering the whole archive ([8e16160](https://github.com/NamesMT/home-hosted/commit/8e16160))

### 🩹 Fixes

- **logs:** Report how many lines a search read, not the window it asked for ([61c4d92](https://github.com/NamesMT/home-hosted/commit/61c4d92))
- **logs:** Widen the window for a stream filter, not only for a search ([a7700ab](https://github.com/NamesMT/home-hosted/commit/a7700ab))
- **logs:** Grow the persistent backfill's window, so it returns the lines it asked for ([5de1365](https://github.com/NamesMT/home-hosted/commit/5de1365))
- **cli:** Name the per-server log directory in `status --json` too ([dc7b14f](https://github.com/NamesMT/home-hosted/commit/dc7b14f))
- **cli:** Stop `logs --lines` answering a count nobody asked for ([4d9cccc](https://github.com/NamesMT/home-hosted/commit/4d9cccc))
- **cli:** Refuse a partly numeric --port instead of listening on its prefix ([55b2ab2](https://github.com/NamesMT/home-hosted/commit/55b2ab2))
- **noc-console:** Clear the searched count when leaving disk mode ([c0210b0](https://github.com/NamesMT/home-hosted/commit/c0210b0))
- **stock:** Clear the searched count when leaving disk mode, like noc-console ([15ae80a](https://github.com/NamesMT/home-hosted/commit/15ae80a))
- **cli:** Say a log is unreadable instead of claiming the panel wrote nothing ([09eb6da](https://github.com/NamesMT/home-hosted/commit/09eb6da))
- **cli:** Make `logs --json` agree with the text form about an unreadable log ([979cbdb](https://github.com/NamesMT/home-hosted/commit/979cbdb))
- **cli:** Report the installed UI in `status --json`, alongside the text row ([a7e3e88](https://github.com/NamesMT/home-hosted/commit/a7e3e88))
- **test:** Compare the predicate guard's paths in POSIX form ([cc280e8](https://github.com/NamesMT/home-hosted/commit/cc280e8))
- **proxy:** Hold a plain-HTTP panel route to the exposure bar ([0cd1536](https://github.com/NamesMT/home-hosted/commit/0cd1536))
- **ddns:** Publish only genuinely public IPv6 addresses ([2f25182](https://github.com/NamesMT/home-hosted/commit/2f25182))
- **api:** Branch on a code, not on an error message ([5feaa1b](https://github.com/NamesMT/home-hosted/commit/5feaa1b))
- **api:** Give WorkspaceError a code, so the route stops matching text ([a33c604](https://github.com/NamesMT/home-hosted/commit/a33c604))
- **history:** Return the events of the window the summary is about ([b59f7dd](https://github.com/NamesMT/home-hosted/commit/b59f7dd))
- **host:** Clamp every percentage, so an estimate cannot silence an alert ([b0fb1be](https://github.com/NamesMT/home-hosted/commit/b0fb1be))
- **host:** Clamp the swap percentage on every platform, not just Linux ([369285c](https://github.com/NamesMT/home-hosted/commit/369285c))
- **identity:** A basename is not an identity, so ownership stops matching strangers ([51f8849](https://github.com/NamesMT/home-hosted/commit/51f8849))
- **release:** Refuse a version semver rejects, and test the release guard ([58ece18](https://github.com/NamesMT/home-hosted/commit/58ece18))
- **release:** Validate the version in release-notes, which a stack trace replaced ([5fc42cb](https://github.com/NamesMT/home-hosted/commit/5fc42cb))
- **log-tail:** One poll reads what the bound promises, not the whole backlog ([6f050e1](https://github.com/NamesMT/home-hosted/commit/6f050e1))
- **test:** Isolate each parser before reading it, which broke on Windows ([68f7b4f](https://github.com/NamesMT/home-hosted/commit/68f7b4f))
- **release:** Split the changelog on any line ending, not just LF ([97789d8](https://github.com/NamesMT/home-hosted/commit/97789d8))
- **ui:** Zero bytes is a size, not an unknown — and cover the branches behind the coverage gate ([15d5ede](https://github.com/NamesMT/home-hosted/commit/15d5ede))
- **api:** Bound the restore upload while it arrives, not after it is buffered ([d03e274](https://github.com/NamesMT/home-hosted/commit/d03e274))
- **api:** Bound the UI upload while it arrives, the same gap the restore route had ([91141a1](https://github.com/NamesMT/home-hosted/commit/91141a1))
- **proxy:** Compare both halves of the ACME credential, as the comment claimed ([ff55527](https://github.com/NamesMT/home-hosted/commit/ff55527))
- **noc-console:** One of five formatters missed the unknown guard, and test the module ([ee08f74](https://github.com/NamesMT/home-hosted/commit/ee08f74))
- **noc-console:** Read the `error` fallback, so both UIs report the same failure ([7323393](https://github.com/NamesMT/home-hosted/commit/7323393))
- **tls:** A certificate is valid only inside its window, not just before it expires ([b6d3a94](https://github.com/NamesMT/home-hosted/commit/b6d3a94))
- **tls:** Never hand the server a pair whose key does not match ([7f36997](https://github.com/NamesMT/home-hosted/commit/7f36997))
- **security:** Compare the local control token without leaking it to timing ([8d9ed3c](https://github.com/NamesMT/home-hosted/commit/8d9ed3c))
- **auth:** Warn that `trustProxy` on an exposed bind makes the lockout advisory ([c80eefb](https://github.com/NamesMT/home-hosted/commit/c80eefb))
- **supervisor:** A removed server takes its log files with it ([b2267e7](https://github.com/NamesMT/home-hosted/commit/b2267e7))
- **supervisor:** Reclaim a removed server's history, the other per-id artifact ([b0ef74c](https://github.com/NamesMT/home-hosted/commit/b0ef74c))
- **ddns:** Confirm a cached Cloudflare zone before using it ([78654a9](https://github.com/NamesMT/home-hosted/commit/78654a9))
- **supervisor:** Drop an environment key containing a null byte instead of letting spawn throw ([dc1ddfa](https://github.com/NamesMT/home-hosted/commit/dc1ddfa))
- **health:** A HEAD probe said nothing about the body check it skipped ([945ae26](https://github.com/NamesMT/home-hosted/commit/945ae26))
- **panel:** Refuse to remove a workspace whose process survived the stop ([607498b](https://github.com/NamesMT/home-hosted/commit/607498b))
- **port:** EPERM means the process is alive, not gone ([90504d7](https://github.com/NamesMT/home-hosted/commit/90504d7))
- **stock:** One description per field, not two that disagree ([b1ac57f](https://github.com/NamesMT/home-hosted/commit/b1ac57f))
- **ui:** The removal confirmation promised logs that removal now deletes ([e5b7ef3](https://github.com/NamesMT/home-hosted/commit/e5b7ef3))
- **stock:** The warning notice named one cause and listed another ([57c4a3a](https://github.com/NamesMT/home-hosted/commit/57c4a3a))
- **api:** The documented error envelope required a field the panel omits ([8ae3943](https://github.com/NamesMT/home-hosted/commit/8ae3943))
- **history:** Uptime kept a whole run that ended before the window opened ([f35e770](https://github.com/NamesMT/home-hosted/commit/f35e770))
- **noc-console:** Prune the per-server map that was never pruned ([e554a3c](https://github.com/NamesMT/home-hosted/commit/e554a3c))
- **proxy:** An unsupported URL scheme became a hostname instead of an error ([bf42828](https://github.com/NamesMT/home-hosted/commit/bf42828))
- **proxy:** A trailing slash made a route match something else ([834a037](https://github.com/NamesMT/home-hosted/commit/834a037))
- **ddns:** A zone the host is not inside wrote to a stranger's domain ([4a72539](https://github.com/NamesMT/home-hosted/commit/4a72539))
- **api:** The two input-rejection paths reported different codes ([264d06d](https://github.com/NamesMT/home-hosted/commit/264d06d))
- **tls:** Clearing the certificate discarded a failed listener rebuild ([dbabb64](https://github.com/NamesMT/home-hosted/commit/dbabb64))
- **supervisor:** Dependencies were started in an order that is not topological ([6c19adf](https://github.com/NamesMT/home-hosted/commit/6c19adf))
- **supervisor:** Stopping a dependency said nothing about what it stranded ([2d922a9](https://github.com/NamesMT/home-hosted/commit/2d922a9))
- **ui:** The `dependsOn` hint lost one of its two facts, in opposite ways per UI ([a963fa9](https://github.com/NamesMT/home-hosted/commit/a963fa9))
- **config:** An unstamped file would skip its migration after a schema bump ([6e2cbd1](https://github.com/NamesMT/home-hosted/commit/6e2cbd1))
- **config:** The last two unstamped-schema readers, and a guard that could not fail ([2fa7b5f](https://github.com/NamesMT/home-hosted/commit/2fa7b5f))
- **migrate:** A gap in the migration chain was stamped over ([184b7e8](https://github.com/NamesMT/home-hosted/commit/184b7e8))
- **patch:** An explicit null cleared a key inside a group but not at the top level ([1f58a5d](https://github.com/NamesMT/home-hosted/commit/1f58a5d))
- **noc-console:** An emptied label removed the entry's name ([ea86404](https://github.com/NamesMT/home-hosted/commit/ea86404))
- **config:** A hand-edited null label refused the whole servers file ([45d689e](https://github.com/NamesMT/home-hosted/commit/45d689e))

### 💅 Refactors

- **ui:** One reverse-proxy form for both UIs, not 40 duplicated declarations ([c4b2c60](https://github.com/NamesMT/home-hosted/commit/c4b2c60))
- **servers:** Describe every exit through one formatter ([6117173](https://github.com/NamesMT/home-hosted/commit/6117173))
- **shared:** One plain-object predicate, in place of nine copies ([f1e9cb0](https://github.com/NamesMT/home-hosted/commit/f1e9cb0))
- **proxy:** One isPublicHost, not two that had already diverged ([218ade2](https://github.com/NamesMT/home-hosted/commit/218ade2))
- One manifest reader, not three that had drifted ([4518dd2](https://github.com/NamesMT/home-hosted/commit/4518dd2))
- **ui:** Share the four formatters both UIs had copied, and guard the ratios ([a8509ba](https://github.com/NamesMT/home-hosted/commit/a8509ba))
- **shared:** One SSE bucket key, not three copies that agreed by luck ([9695938](https://github.com/NamesMT/home-hosted/commit/9695938))
- **shared:** Share the rebind wait, and record why the RPC client does not move ([4c60631](https://github.com/NamesMT/home-hosted/commit/4c60631))
- **ui:** One API client for the calls both UIs copied, done by editing ([fbc8276](https://github.com/NamesMT/home-hosted/commit/fbc8276))
- **state:** Drop a builder the workspaces refactor orphaned, and guard the class ([a61ee9c](https://github.com/NamesMT/home-hosted/commit/a61ee9c))
- **paths:** Remove six path helpers nothing called, and guard the file ([45948c8](https://github.com/NamesMT/home-hosted/commit/45948c8))
- **ui:** Share `formatRatio` too, and document the whole shared surface ([4d83b24](https://github.com/NamesMT/home-hosted/commit/4d83b24))
- **api:** One home for the unknown-server failure, not three ([6e095d1](https://github.com/NamesMT/home-hosted/commit/6e095d1))
- **cli:** One home for each command's description, not two ([7649d9b](https://github.com/NamesMT/home-hosted/commit/7649d9b))
- **api:** Route schemas belong in contracts, and the rule said more than it meant ([c04d1a5](https://github.com/NamesMT/home-hosted/commit/c04d1a5))

### 📖 Documentation

- Say that a successful `npm publish` is the signal, so the poll is not restored ([17f4a17](https://github.com/NamesMT/home-hosted/commit/17f4a17))
- Name the per-server log files, not just their directory ([a7c2c3d](https://github.com/NamesMT/home-hosted/commit/a7c2c3d))
- Record the skip counts and what to watch in them ([df8f0c4](https://github.com/NamesMT/home-hosted/commit/df8f0c4))
- Document the shared proxy form, and correct the alias claim ([dc06ee2](https://github.com/NamesMT/home-hosted/commit/dc06ee2))
- Document the route's `dnsAccount`, which only appeared in an example ([d1209b5](https://github.com/NamesMT/home-hosted/commit/d1209b5))
- Document `logBufferLines`, which no user doc mentioned ([300511f](https://github.com/NamesMT/home-hosted/commit/300511f))
- Record the measured tick cost, so the next round does not re-derive it ([bcbd672](https://github.com/NamesMT/home-hosted/commit/bcbd672))
- Split AGENTS.md into orientation plus .agentDocs/, and add the conciseness rules ([8f1bbec](https://github.com/NamesMT/home-hosted/commit/8f1bbec))
- Restore three facts the AGENTS.md split dropped ([b73e9d3](https://github.com/NamesMT/home-hosted/commit/b73e9d3))
- **agent:** Distill the verification lessons into GOTCHAS ([2e72cce](https://github.com/NamesMT/home-hosted/commit/2e72cce))
- **agent:** Distill the verification lessons into GOTCHAS" ([f1ca207](https://github.com/NamesMT/home-hosted/commit/f1ca207))
- Give a memory-less agent the setup and stack facts ([93ecf50](https://github.com/NamesMT/home-hosted/commit/93ecf50))
- Adopt the working-method rules from the ruleset, adapted ([3d25744](https://github.com/NamesMT/home-hosted/commit/3d25744))
- Let an agent fix the root cause, and drop the setup basics ([da85fc5](https://github.com/NamesMT/home-hosted/commit/da85fc5))
- Record that pnpm-workspace.yaml is load-bearing ([ec5d1f6](https://github.com/NamesMT/home-hosted/commit/ec5d1f6))
- Record the measured startup cost, and what it is not ([14b0833](https://github.com/NamesMT/home-hosted/commit/14b0833))
- **agent:** One canonical AGENTS.md structure, and state the method inline ([0c4839b](https://github.com/NamesMT/home-hosted/commit/0c4839b))
- Take workspace-private context out of the published skeleton ([ddb6499](https://github.com/NamesMT/home-hosted/commit/ddb6499))
- Ship the two user-visible CLI improvements, and check shipped-doc links ([415f7de](https://github.com/NamesMT/home-hosted/commit/415f7de))
- Index all eight scripts, including the two that gate something ([70d0f8f](https://github.com/NamesMT/home-hosted/commit/70d0f8f))
- Record the fraction-bound trap, and how the existing test caught it ([32b58a5](https://github.com/NamesMT/home-hosted/commit/32b58a5))
- Correct a distance I stated without measuring ([f0fb75d](https://github.com/NamesMT/home-hosted/commit/f0fb75d))
- Record the guard-strength distinction, with the measured zero ([47eb982](https://github.com/NamesMT/home-hosted/commit/47eb982))
- Record the CRLF trap that only the platform gate could catch ([eebd47a](https://github.com/NamesMT/home-hosted/commit/eebd47a))
- Record that `cookieSecure: auto` rests on srvx's forwarded-proto handling ([e5fbd2f](https://github.com/NamesMT/home-hosted/commit/e5fbd2f))
- Document the `status --json` field scripts now depend on ([46e946e](https://github.com/NamesMT/home-hosted/commit/46e946e))
- **auth:** The session lifetime is an idle timeout, and the UI said otherwise ([0052250](https://github.com/NamesMT/home-hosted/commit/0052250))
- **readme:** The trustProxy advice named the benefit and not the cost ([44c7899](https://github.com/NamesMT/home-hosted/commit/44c7899))
- The placeholder list was three names short ([a333337](https://github.com/NamesMT/home-hosted/commit/a333337))
- Name `enabled` in the server field reference ([3ea7751](https://github.com/NamesMT/home-hosted/commit/3ea7751))
- List .proxy/ in the README state layout ([454cf2c](https://github.com/NamesMT/home-hosted/commit/454cf2c))
- Three route families the UI contract never named ([31a5a2e](https://github.com/NamesMT/home-hosted/commit/31a5a2e))
- The SSE frame table hid the field that says which workspace ([9573ee9](https://github.com/NamesMT/home-hosted/commit/9573ee9))
- The README still promised an ordering the code only half-keeps ([a1eb4aa](https://github.com/NamesMT/home-hosted/commit/a1eb4aa))

### ✅ Tests

- **nanny:** Name the wait that timed out, and give the Windows gate the cause ([7be13ff](https://github.com/NamesMT/home-hosted/commit/7be13ff))
- **logs:** Pin the tail sizes the Logs page offers, and stop a nanny flake ([765fcd5](https://github.com/NamesMT/home-hosted/commit/765fcd5))
- **noc-console:** Extract and pin the live-config guard, and detach its snapshot ([cf87c70](https://github.com/NamesMT/home-hosted/commit/cf87c70))
- **logs:** Pin a stream filter and a search applied together ([d482278](https://github.com/NamesMT/home-hosted/commit/d482278))
- **nanny:** Wait for the log line instead of racing the flush ([7fee2ba](https://github.com/NamesMT/home-hosted/commit/7fee2ba))
- **noc-console:** Pin the disk-mode stream and search controls ([64de4dc](https://github.com/NamesMT/home-hosted/commit/64de4dc))
- **stock:** Mount the logs view with the tip stubbed, so the filter test runs ([d5d5ec1](https://github.com/NamesMT/home-hosted/commit/d5d5ec1))
- Fix six assertions that could never fail, and guard workspace defaults ([e3871a0](https://github.com/NamesMT/home-hosted/commit/e3871a0))
- **api:** Give the panel schema check a message, like its siblings ([8118b09](https://github.com/NamesMT/home-hosted/commit/8118b09))
- Skip the openssl-dependent tests instead of silently passing them ([8794c48](https://github.com/NamesMT/home-hosted/commit/8794c48))
- **api:** Skip the proxy TLS tests instead of silently passing them ([fa6aa4d](https://github.com/NamesMT/home-hosted/commit/fa6aa4d))
- Finish the openssl skip audit — three more files were silently passing ([379580c](https://github.com/NamesMT/home-hosted/commit/379580c))
- **api:** Pin the assumption that makes the upload guards safe ([7e2d83a](https://github.com/NamesMT/home-hosted/commit/7e2d83a))
- **port:** Cover the two pid shapes `lsof` and `fuser` really emit ([bebce76](https://github.com/NamesMT/home-hosted/commit/bebce76))
- **backups:** Pin the archive-entry allowlist, the restore path's security boundary ([7ad4896](https://github.com/NamesMT/home-hosted/commit/7ad4896))
- **api:** Make two assertions unable to pass on a missing response ([5b3590b](https://github.com/NamesMT/home-hosted/commit/5b3590b))
- **stock:** Cover the log stream's refcount, which nothing exercised ([134f69d](https://github.com/NamesMT/home-hosted/commit/134f69d))
- **archive:** Pin what decides "the password is wrong" ([f99e1ad](https://github.com/NamesMT/home-hosted/commit/f99e1ad))
- **panel:** Pin that notification cooldowns are workspace-scoped ([78dd137](https://github.com/NamesMT/home-hosted/commit/78dd137))
- **ddns:** Cover every provider's credential check, not two of fourteen ([d814038](https://github.com/NamesMT/home-hosted/commit/d814038))
- Pin that .git stays out of the generated list, and the global include route ([2e9d24f](https://github.com/NamesMT/home-hosted/commit/2e9d24f))
- **supervisor:** Pin that an expanded secret never reaches the log ([7302ee0](https://github.com/NamesMT/home-hosted/commit/7302ee0))
- **ui-release:** Pin that a redirect cannot carry the token off GitHub ([d527b6a](https://github.com/NamesMT/home-hosted/commit/d527b6a))
- **backups:** Pin the same-origin target pairing on the restore path ([47a0e3a](https://github.com/NamesMT/home-hosted/commit/47a0e3a))
- **backups:** Pin the single-flight, counted rather than assumed ([a38091f](https://github.com/NamesMT/home-hosted/commit/a38091f))
- One openssl probe, not eleven copies of it ([52e9c8f](https://github.com/NamesMT/home-hosted/commit/52e9c8f))
- Share the ArkType config parser, and leave the rest of the duplication alone ([d523c17](https://github.com/NamesMT/home-hosted/commit/d523c17))
- **config:** Pin that every parsed group is a declared key ([71ceaf7](https://github.com/NamesMT/home-hosted/commit/71ceaf7))
- Drop the padding I added while chasing a coverage number ([0630942](https://github.com/NamesMT/home-hosted/commit/0630942))
- Drop a loop that re-asserted bounds its own equalities already pin ([34e65ec](https://github.com/NamesMT/home-hosted/commit/34e65ec))
- **cli:** Pin that `status --json` never prints the run.json token ([9f53103](https://github.com/NamesMT/home-hosted/commit/9f53103))
- **auth:** Pin that the boot password stops being served once replaced ([ba77157](https://github.com/NamesMT/home-hosted/commit/ba77157))
- **exposure:** Cover the default-password refusal, which no call ever took ([bf78e54](https://github.com/NamesMT/home-hosted/commit/bf78e54))
- **providers:** Cover the two pure helpers on the spawn path ([afc8645](https://github.com/NamesMT/home-hosted/commit/afc8645))
- **cli:** Cover the `restart --workspace` refusal, which had no test ([3b04eeb](https://github.com/NamesMT/home-hosted/commit/3b04eeb))
- **cli:** Pin that `migrate --dry-run` writes nothing ([8a85544](https://github.com/NamesMT/home-hosted/commit/8a85544))
- **shared:** Cover the API client that moved, which the coverage gate caught ([f056490](https://github.com/NamesMT/home-hosted/commit/f056490))
- **shared:** Cover the last uncovered paths, so the area floor has room again ([3a55f3a](https://github.com/NamesMT/home-hosted/commit/3a55f3a))
- **events:** Cover the SSE fan-out, and drop a getter nothing has ever read ([520643a](https://github.com/NamesMT/home-hosted/commit/520643a))
- **nanny:** Pin the trap-before-spawn ordering, and record why `pending` cannot fire ([4f7e80e](https://github.com/NamesMT/home-hosted/commit/4f7e80e))
- **template:** Pin why a substituted value cannot rewrite the template ([1f8f3eb](https://github.com/NamesMT/home-hosted/commit/1f8f3eb))
- **logs:** Pin that a log search ignores case ([ca2d3ce](https://github.com/NamesMT/home-hosted/commit/ca2d3ce))
- **api:** The fixture built server views the contract rejects ([b1709b7](https://github.com/NamesMT/home-hosted/commit/b1709b7))
- **api:** Validate the /healthz body against the schema it publishes ([d71ed72](https://github.com/NamesMT/home-hosted/commit/d71ed72))
- Drop two assertions that could not fail ([2163db3](https://github.com/NamesMT/home-hosted/commit/2163db3))
- **proxy:** Pin the hostname-coverage rule that decides what a route serves ([113ca04](https://github.com/NamesMT/home-hosted/commit/113ca04))
- **auth:** Pin the trustProxy round trip the feature could regress on ([bd4b87c](https://github.com/NamesMT/home-hosted/commit/bd4b87c))
- **config:** Cover the field whose null is a value, not a removal ([5acca69](https://github.com/NamesMT/home-hosted/commit/5acca69))

### 🤖 CI

- Stop waiting five minutes for npm to show a package it accepted ([0aa6b4b](https://github.com/NamesMT/home-hosted/commit/0aa6b4b))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.17

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.16...v0.7.17)

### 🩹 Fixes

- **logs:** Honour a tail larger than one read chunk ([751caaf](https://github.com/NamesMT/home-hosted/commit/751caaf))

### ✅ Tests

- **logs:** Pin the search-window symptom of the truncation ([5b95b26](https://github.com/NamesMT/home-hosted/commit/5b95b26))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.16

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.15...v0.7.16)

### 🔥 Performance

- **cli:** Read only the tail `logs` needs, not both whole files ([7351b20](https://github.com/NamesMT/home-hosted/commit/7351b20))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.15

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.13...v0.7.15)

### 🔥 Performance

- **host:** Cache the swap reading, which cost a process spawn per sample ([1f9fdc8](https://github.com/NamesMT/home-hosted/commit/1f9fdc8))

### 🩹 Fixes

- **cli:** `logs --follow` was eating blank lines ([e2adb02](https://github.com/NamesMT/home-hosted/commit/e2adb02))

### 💅 Refactors

- **host:** Drop resetSwapCache, which nothing calls ([497ee17](https://github.com/NamesMT/home-hosted/commit/497ee17))

### 🏡 Chore

- **release:** V0.7.14 ([b9d4d19](https://github.com/NamesMT/home-hosted/commit/b9d4d19))

### ✅ Tests

- **host-monitor:** Detect a re-sample by identity, not by a wall clock ([55c5917](https://github.com/NamesMT/home-hosted/commit/55c5917))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.14

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.13...v0.7.14)

### 🔥 Performance

- **host:** Cache the swap reading, which cost a process spawn per sample ([1f9fdc8](https://github.com/NamesMT/home-hosted/commit/1f9fdc8))

### ✅ Tests

- **host-monitor:** Detect a re-sample by identity, not by a wall clock ([55c5917](https://github.com/NamesMT/home-hosted/commit/55c5917))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.13

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.12...v0.7.13)

### 🚀 Enhancements

- **cli:** Add `restart <id>`, so the shell can restart one server ([b8c3fc6](https://github.com/NamesMT/home-hosted/commit/b8c3fc6))

### 🩹 Fixes

- **host:** Read macOS available memory the way macOS defines it ([9841aaa](https://github.com/NamesMT/home-hosted/commit/9841aaa))

### ✅ Tests

- **cli:** Cover the published bin, and the cwd condition that hid a broken import ([116e90f](https://github.com/NamesMT/home-hosted/commit/116e90f))
- **cli:** Pass the tsx loader as a file URL, so the new bin test runs on Windows ([16e1e7c](https://github.com/NamesMT/home-hosted/commit/16e1e7c))
- **cli:** Cover the interactive half of io.ts, which was 42.5% ([deb713b](https://github.com/NamesMT/home-hosted/commit/deb713b))
- **host:** Reach the swap and memory alerts, which nothing crossed ([b6ba75f](https://github.com/NamesMT/home-hosted/commit/b6ba75f))
- **host:** Scope each alert assertion to its own alert kind ([76ee4cc](https://github.com/NamesMT/home-hosted/commit/76ee4cc))
- **cli:** Stop the bare-restart test from detaching a daemon ([4131a0e](https://github.com/NamesMT/home-hosted/commit/4131a0e))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.12

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.11...v0.7.12)

### 🚀 Enhancements

- **cli:** Add `home-hosted logs`, so the panel's own output is reachable ([2d1979a](https://github.com/NamesMT/home-hosted/commit/2d1979a))

### 🩹 Fixes

- **noc-console:** An emptied number box no longer refuses the whole save ([085e620](https://github.com/NamesMT/home-hosted/commit/085e620))
- **noc-console:** Repair the DDNS draft too, which the last pass missed ([218ecca](https://github.com/NamesMT/home-hosted/commit/218ecca))
- **panel:** Publish a frame when the served UI changes ([ad34ba3](https://github.com/NamesMT/home-hosted/commit/ad34ba3))
- **cli:** Resolve the two directory imports, so `up` works from any directory ([17a61a2](https://github.com/NamesMT/home-hosted/commit/17a61a2))

### 💅 Refactors

- **proxy:** One place that posts a configuration, so a refusal is always recorded ([48a1454](https://github.com/NamesMT/home-hosted/commit/48a1454))
- **ui:** Drop five helpers nothing calls ([a1c3936](https://github.com/NamesMT/home-hosted/commit/a1c3936))

### 📖 Documentation

- Say which workflow runs when, and why the platform gate is not per-push ([3f3cba5](https://github.com/NamesMT/home-hosted/commit/3f3cba5))

### ✅ Tests

- **proc:** Make the CPU-sample flake say what went wrong, and stop it flaking ([2144cfa](https://github.com/NamesMT/home-hosted/commit/2144cfa))

### 🤖 CI

- Bound every job, so a stalled runner is reported instead of parked ([4d130e4](https://github.com/NamesMT/home-hosted/commit/4d130e4))

### ❤️ Contributors

- NamesMT

## v0.7.11

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.10...v0.7.11)

### 🩹 Fixes

- **noc-console:** An emptied proxy port is not a string ([6accea6](https://github.com/NamesMT/home-hosted/commit/6accea6))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.10

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.9...v0.7.10)

### 🩹 Fixes

- **noc-console:** Carry the route-edit guard and the tail race fix into the other UI ([e34a30c](https://github.com/NamesMT/home-hosted/commit/e34a30c))

### ✅ Tests

- Resolve `@/…` from the UI that asks, so every UI's own tests can mount a component ([6738cbd](https://github.com/NamesMT/home-hosted/commit/6738cbd))
- **noc-console:** Pin the log-tail race, and record the alias rule in AGENTS.md ([7f0b189](https://github.com/NamesMT/home-hosted/commit/7f0b189))

### ❤️ Contributors

- NamesMT

## v0.7.9

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.7...v0.7.9)

### 🩹 Fixes

- **api:** Declare the stored entry POST/PATCH really return, not a view ([abce4b4](https://github.com/NamesMT/home-hosted/commit/abce4b4))
- **metrics:** Escape a label value, so a Windows disk path does not break the scrape ([26fce4f](https://github.com/NamesMT/home-hosted/commit/26fce4f))
- **identity:** Read a Windows-escaped quote as a literal, not a delimiter ([57e8047](https://github.com/NamesMT/home-hosted/commit/57e8047))
- **ui:** Name every toggle switch, and stop three ways a live view showed stale state ([ada0c58](https://github.com/NamesMT/home-hosted/commit/ada0c58))
- **ui:** Show the panel's reason when an uploaded restore fails ([9056e85](https://github.com/NamesMT/home-hosted/commit/9056e85))
- **ui:** Confirm destructive actions in a popover, and keep a route edit through a live frame ([c8ad4b6](https://github.com/NamesMT/home-hosted/commit/c8ad4b6))
- **ui:** A cleared required number no longer refuses the whole save ([06b50ae](https://github.com/NamesMT/home-hosted/commit/06b50ae))
- **ui:** Confirm forgetting DDNS credentials in a popover ([a455ed9](https://github.com/NamesMT/home-hosted/commit/a455ed9))
- **noc-console:** Confirm destructive actions in a sheet, not by arming the button ([33250e3](https://github.com/NamesMT/home-hosted/commit/33250e3))
- **ui:** Keep auto-following the log once the buffer reaches its cap ([01b5dbb](https://github.com/NamesMT/home-hosted/commit/01b5dbb))
- **ui:** Resetting one control group no longer discards an edit in another ([9d86b51](https://github.com/NamesMT/home-hosted/commit/9d86b51))

### 🏡 Chore

- **release:** V0.7.8 ([a793852](https://github.com/NamesMT/home-hosted/commit/a793852))

### ✅ Tests

- **cli:** Pin the colour seam every command prints through ([33ccad9](https://github.com/NamesMT/home-hosted/commit/33ccad9))
- Stop two intermittent full-suite failures, and make them say why ([5cbafdf](https://github.com/NamesMT/home-hosted/commit/5cbafdf))
- **config:** Cover the dependency validation that reports cycles and dangling ids ([43e2485](https://github.com/NamesMT/home-hosted/commit/43e2485))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.8

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.7...v0.7.8)

### 🩹 Fixes

- **api:** Declare the stored entry POST/PATCH really return, not a view ([abce4b4](https://github.com/NamesMT/home-hosted/commit/abce4b4))
- **metrics:** Escape a label value, so a Windows disk path does not break the scrape ([26fce4f](https://github.com/NamesMT/home-hosted/commit/26fce4f))
- **identity:** Read a Windows-escaped quote as a literal, not a delimiter ([57e8047](https://github.com/NamesMT/home-hosted/commit/57e8047))
- **ui:** Name every toggle switch, and stop three ways a live view showed stale state ([ada0c58](https://github.com/NamesMT/home-hosted/commit/ada0c58))
- **ui:** Show the panel's reason when an uploaded restore fails ([9056e85](https://github.com/NamesMT/home-hosted/commit/9056e85))
- **ui:** Confirm destructive actions in a popover, and keep a route edit through a live frame ([c8ad4b6](https://github.com/NamesMT/home-hosted/commit/c8ad4b6))
- **ui:** A cleared required number no longer refuses the whole save ([06b50ae](https://github.com/NamesMT/home-hosted/commit/06b50ae))

### ✅ Tests

- **cli:** Pin the colour seam every command prints through ([33ccad9](https://github.com/NamesMT/home-hosted/commit/33ccad9))
- Stop two intermittent full-suite failures, and make them say why ([5cbafdf](https://github.com/NamesMT/home-hosted/commit/5cbafdf))
- **config:** Cover the dependency validation that reports cycles and dangling ids ([43e2485](https://github.com/NamesMT/home-hosted/commit/43e2485))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.7

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.6...v0.7.7)

### 🩹 Fixes

- **api:** Turning authentication off could leave the panel exposed through the proxy ([81cd870](https://github.com/NamesMT/home-hosted/commit/81cd870))
- **api:** Clearing the password could leave the panel exposed through the proxy ([fd06627](https://github.com/NamesMT/home-hosted/commit/fd06627))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.6

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.5...v0.7.6)

### 🩹 Fixes

- **init:** The scaffold's .gitignore ignored the workspace definitions it promises to track ([acfaca5](https://github.com/NamesMT/home-hosted/commit/acfaca5))
- **cli:** A local call settles when the panel cuts the response mid-body ([4a367d3](https://github.com/NamesMT/home-hosted/commit/4a367d3))
- **layout:** An unreadable legacy config is reported, not silently abandoned ([c360126](https://github.com/NamesMT/home-hosted/commit/c360126))

### ✅ Tests

- **cli:** Pin ui-update's --check precedence and its refusal to guess ([90768cf](https://github.com/NamesMT/home-hosted/commit/90768cf))
- **config-watch:** Keep the poll on, so the macOS watch cannot flake ([81d9f2c](https://github.com/NamesMT/home-hosted/commit/81d9f2c))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.5

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.4...v0.7.5)

### 🩹 Fixes

- **supervisor:** A bootstrap that cannot spawn, a stop that reached nothing, a leaked listener ([6a8457d](https://github.com/NamesMT/home-hosted/commit/6a8457d))
- **backups:** A restore may not write through a symlink out of the declared path ([6a0620d](https://github.com/NamesMT/home-hosted/commit/6a0620d))
- **proxy:** A nanny that cannot be spawned no longer ends the panel ([17b7bfe](https://github.com/NamesMT/home-hosted/commit/17b7bfe))
- **backups:** Resolve both sides of the path check, so macOS paths are not refused ([6e5fd35](https://github.com/NamesMT/home-hosted/commit/6e5fd35))
- **proxy:** An upstream on the scheme's default port is usable ([0e416ef](https://github.com/NamesMT/home-hosted/commit/0e416ef))
- **log-tail:** A backfill no longer drops a whole line ([55fc689](https://github.com/NamesMT/home-hosted/commit/55fc689))
- **proxy:** The engine probe really escalates to SIGKILL ([f2a556b](https://github.com/NamesMT/home-hosted/commit/f2a556b))
- **proxy:** A stop kills every surviving pid, not just one ([f79d706](https://github.com/NamesMT/home-hosted/commit/f79d706))
- **proxy:** One route per host and path, and no ACME for dotted digits ([7db5287](https://github.com/NamesMT/home-hosted/commit/7db5287))
- **archive:** A directory vanishing mid-walk does not fail the backup ([7e80fa2](https://github.com/NamesMT/home-hosted/commit/7e80fa2))
- **cli:** Ui-update records the release it fetched, not the archive's stale tag ([8fc0f92](https://github.com/NamesMT/home-hosted/commit/8fc0f92))
- **cli:** Ui-switch records the release it fetched, not the archive's stale tag ([881643d](https://github.com/NamesMT/home-hosted/commit/881643d))

### 📖 Documentation

- Correct the proxy certificate route, and list the proxy endpoints ([d6fb79a](https://github.com/NamesMT/home-hosted/commit/d6fb79a))
- Fix six claims the code contradicts ([b168cd6](https://github.com/NamesMT/home-hosted/commit/b168cd6))

### ✅ Tests

- **contracts:** Scan every source file for genericity, not a hand-kept list ([bda6cea](https://github.com/NamesMT/home-hosted/commit/bda6cea))
- **coverage:** Floor each area, so a whole module cannot quietly drop out ([5facd96](https://github.com/NamesMT/home-hosted/commit/5facd96))
- **proxy:** Keep the default-port regression off real listener ports ([88ffd67](https://github.com/NamesMT/home-hosted/commit/88ffd67))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.4

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.3...v0.7.4)

### 🩹 Fixes

- **nanny:** Arm the stop traps before the child exists ([ec61e16](https://github.com/NamesMT/home-hosted/commit/ec61e16))

### 📖 Documentation

- **README:** Revise README ([0086a64](https://github.com/NamesMT/home-hosted/commit/0086a64))

### ✅ Tests

- **panel:** Cover the real PanelService, and refresh the stale README media ([a031a61](https://github.com/NamesMT/home-hosted/commit/a031a61))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))
- Trung Dang ([@NamesMT](https://github.com/NamesMT))

## v0.7.3

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.2...v0.7.3)

### 🚀 Enhancements

- **proxy:** Answer DNS-01 through the panel's own DNS accounts ([f984594](https://github.com/NamesMT/home-hosted/commit/f984594))
- **ddns:** Add a Namecheap API provider ([f7bc12a](https://github.com/NamesMT/home-hosted/commit/f7bc12a))

### 📖 Documentation

- **ui:** Page paths are part of the UI contract ([940d46a](https://github.com/NamesMT/home-hosted/commit/940d46a))

### 🏡 Chore

- **devcontainer:** Migrate pnpm store mount to XDG ~/.local/share/pnpm ([28322f0](https://github.com/NamesMT/home-hosted/commit/28322f0))
- Stamp ui.json when the commit is made ([cd5063d](https://github.com/NamesMT/home-hosted/commit/cd5063d))

### ✅ Tests

- **proxy:** Run the engine-binary probes on Linux and macOS only ([2a1312d](https://github.com/NamesMT/home-hosted/commit/2a1312d))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.2

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.1...v0.7.2)

### 🚀 Enhancements

- **proxy:** Reverse proxy with automatic HTTPS, driven by the panel ([60039ad](https://github.com/NamesMT/home-hosted/commit/60039ad))
- **proxy:** Several uploaded certificates, and never a dead handshake ([637e45c](https://github.com/NamesMT/home-hosted/commit/637e45c))
- **ui:** Uploaded certificates are a list, and a route shows its certificate state ([be823fe](https://github.com/NamesMT/home-hosted/commit/be823fe))

### 🩹 Fixes

- **proxy:** Reach the engine with the account and the ports it actually has ([b9c68b1](https://github.com/NamesMT/home-hosted/commit/b9c68b1))
- **proxy:** Keep the uploaded certificate while a route serves it ([5ca6898](https://github.com/NamesMT/home-hosted/commit/5ca6898))
- **proxy:** One ACME issuer, and say what the challenge needs ([b91a1a2](https://github.com/NamesMT/home-hosted/commit/b91a1a2))
- **ui:** Stop the proxy page from scrolling the document ([196fe58](https://github.com/NamesMT/home-hosted/commit/196fe58))
- **proxy:** Apply the current configuration to a reattached engine ([0d3dbfb](https://github.com/NamesMT/home-hosted/commit/0d3dbfb))
- **proxy:** Never serve an uploaded pair that cannot be used ([6c08bfc](https://github.com/NamesMT/home-hosted/commit/6c08bfc))
- **proxy:** Key the certificate snapshot on the config and the pair files ([1e22a33](https://github.com/NamesMT/home-hosted/commit/1e22a33))
- **proxy:** The not-ready page covers the whole host, prefix or not ([adb052c](https://github.com/NamesMT/home-hosted/commit/adb052c))
- **ui:** The setcap command reads as inline code ([45bbd30](https://github.com/NamesMT/home-hosted/commit/45bbd30))
- **ui:** The copy button sits on the same line as what it copies ([f990018](https://github.com/NamesMT/home-hosted/commit/f990018))

### 📖 Documentation

- README typo ([126139e](https://github.com/NamesMT/home-hosted/commit/126139e))
- Mark which endpoints are workspace-scoped ([f7db7de](https://github.com/NamesMT/home-hosted/commit/f7db7de))
- README update ([b9f48ee](https://github.com/NamesMT/home-hosted/commit/b9f48ee))

### ✅ Tests

- **proxy:** Write the fake engine to the path the panel would use ([a10588f](https://github.com/NamesMT/home-hosted/commit/a10588f))
- **proxy:** Test expiry by moving the clock, not by backdating the certificate ([3c010cf](https://github.com/NamesMT/home-hosted/commit/3c010cf))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))
- Trung Dang ([@NamesMT](https://github.com/NamesMT))

## v0.7.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.7.0...v0.7.1)

### 🩹 Fixes

- **cli:** Bind the port `--port` asked for ([63f1921](https://github.com/NamesMT/home-hosted/commit/63f1921))

### 🏡 Chore

- **dev:** Keep dev servers and test panels in the 6xxx range ([930f1bf](https://github.com/NamesMT/home-hosted/commit/930f1bf))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.7.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.6.8...v0.7.0)

### 🚀 Enhancements

- **workspaces:** ⚠️  State, settings and servers per workspace ([edb5962](https://github.com/NamesMT/home-hosted/commit/edb5962))
- **ui:** ⚠️  Global-first navigation and root opens Global Overview ([c62bf33](https://github.com/NamesMT/home-hosted/commit/c62bf33))
- **noc-console:** Full workspace support ([ddd6144](https://github.com/NamesMT/home-hosted/commit/ddd6144))

#### ⚠️ Breaking Changes

- **workspaces:** ⚠️  State, settings and servers per workspace ([edb5962](https://github.com/NamesMT/home-hosted/commit/edb5962))
- **ui:** ⚠️  Global-first navigation and root opens Global Overview ([c62bf33](https://github.com/NamesMT/home-hosted/commit/c62bf33))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.6.8

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.6.7...v0.6.8)

### 🚀 Enhancements

- **backups:** Pick what a backup captures, and restore from a dialog ([b8584ca](https://github.com/NamesMT/home-hosted/commit/b8584ca))

### 🩹 Fixes

- **ddns:** Store credentials for an account that is not saved yet ([596506c](https://github.com/NamesMT/home-hosted/commit/596506c))
- **ddns:** One Save for the page, and the hostname caret stays put ([0d45b03](https://github.com/NamesMT/home-hosted/commit/0d45b03))
- **ddns:** Proxying is a per-hostname choice ([b90917c](https://github.com/NamesMT/home-hosted/commit/b90917c))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.6.7

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.6.6...v0.6.7)

### 🚀 Enhancements

- **ddns:** Keep hostnames pointed at this machine's public IP ([a854102](https://github.com/NamesMT/home-hosted/commit/a854102))

### 🩹 Fixes

- **logs:** Stop losing a persistent entry's output ([48995c5](https://github.com/NamesMT/home-hosted/commit/48995c5))

### 📖 Documentation

- Say what start/stop actually touch ([49d3038](https://github.com/NamesMT/home-hosted/commit/49d3038))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.6.6

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.6.5...v0.6.6)

### 🚀 Enhancements

- **cli:** Per-server start/stop, and the version on up/down ([23d59e1](https://github.com/NamesMT/home-hosted/commit/23d59e1))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.6.5

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.6.4...v0.6.5)

### 🩹 Fixes

- **ui:** Stop the server editor aliasing live config ([34676d0](https://github.com/NamesMT/home-hosted/commit/34676d0))

### 📖 Documentation

- **meta:** Sharper npm description and keywords for search ([098595d](https://github.com/NamesMT/home-hosted/commit/098595d))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.6.4

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.6.3...v0.6.4)

### 🚀 Enhancements

- **ui:** Bring noc-console up to date with persistent ([421105b](https://github.com/NamesMT/home-hosted/commit/421105b))

### ❤️ Contributors

- NamesMT

## v0.6.3

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.6.2...v0.6.3)

### 🚀 Enhancements

- **servers:** Keep an entry running through a panel stop, with its logs ([66bda88](https://github.com/NamesMT/home-hosted/commit/66bda88))

### 🩹 Fixes

- **test:** Keep the new suites running on Windows ([7064a80](https://github.com/NamesMT/home-hosted/commit/7064a80))
- **test:** Let the nanny suite clean up on Windows ([0bad678](https://github.com/NamesMT/home-hosted/commit/0bad678))

### 📖 Documentation

- Trim the release and nanny notes in AGENTS.md ([083c2f3](https://github.com/NamesMT/home-hosted/commit/083c2f3))

### 🏡 Chore

- Drop a stray gh cache artifact from the tree ([d23377e](https://github.com/NamesMT/home-hosted/commit/d23377e))

### ✅ Tests

- Measure every source file and cover the HTTP surface ([84f2482](https://github.com/NamesMT/home-hosted/commit/84f2482))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.6.2

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.6.1...v0.6.2)

### 🩹 Fixes

- **ui:** Make an interrupted or overlapping install recoverable ([f08a4b0](https://github.com/NamesMT/home-hosted/commit/f08a4b0))
- **config-watch:** Compare the reported filename by basename ([a556f22](https://github.com/NamesMT/home-hosted/commit/a556f22))

### 📖 Documentation

- Rename the example server to omniroute, and show a compose stack ([5973bd4](https://github.com/NamesMT/home-hosted/commit/5973bd4))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.6.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.6.0...v0.6.1)

### 🚀 Enhancements

- **ui:** Let a UI declare where it came from, and follow it ([b52ee2a](https://github.com/NamesMT/home-hosted/commit/b52ee2a))

### 🩹 Fixes

- **ui:** Close the reinstall loop, and the boot-path defects behind it ([ed798b8](https://github.com/NamesMT/home-hosted/commit/ed798b8))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.6.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.5.0...v0.6.0)

### 🚀 Enhancements

- **cli:** An hh alias for the installed command ([eead327](https://github.com/NamesMT/home-hosted/commit/eead327))
- **cli:** Per-command --help ([bd5f5d3](https://github.com/NamesMT/home-hosted/commit/bd5f5d3))
- **cli:** Color the curated help text ([818e6a8](https://github.com/NamesMT/home-hosted/commit/818e6a8))
- **supervisor:** Add a `kill` policy to onPortConflict ([fd46fbd](https://github.com/NamesMT/home-hosted/commit/fd46fbd))
- **supervisor:** Identify a detached successor by its argv, not only the env marker ([f0f07b9](https://github.com/NamesMT/home-hosted/commit/f0f07b9))

### 🩹 Fixes

- **identity:** Stop trimming argv words when comparing a spawn ([d5a6aae](https://github.com/NamesMT/home-hosted/commit/d5a6aae))
- **identity:** Compare arguments literally, never by basename ([03fef51](https://github.com/NamesMT/home-hosted/commit/03fef51))
- **supervisor:** Honour stop.graceMs, stop adopted successors when disabled ([173b740](https://github.com/NamesMT/home-hosted/commit/173b740))
- Windows and macOS findings from the first cross-platform run ([40f9ea1](https://github.com/NamesMT/home-hosted/commit/40f9ea1))
- **identity:** Read an argument through the quoting Windows reports ([164e197](https://github.com/NamesMT/home-hosted/commit/164e197))

### 💅 Refactors

- ⚠️  Rename hh2 to hh ([add94d7](https://github.com/NamesMT/home-hosted/commit/add94d7))

### 📖 Documentation

- Rework the README's why, flags and endpoint tables ([c655f9e](https://github.com/NamesMT/home-hosted/commit/c655f9e))

### ✅ Tests

- Temporary Windows identity diagnostic ([2413ae5](https://github.com/NamesMT/home-hosted/commit/2413ae5))
- Refine the Windows identity diagnostic ([e7fd9b5](https://github.com/NamesMT/home-hosted/commit/e7fd9b5))

### 🤖 CI

- **release:** Give npm five minutes to show the publish ([6990c51](https://github.com/NamesMT/home-hosted/commit/6990c51))
- Run the suite on macOS and Windows, dispatched or called ([467e1d0](https://github.com/NamesMT/home-hosted/commit/467e1d0))
- **release:** Gate the release on the macOS and Windows suite ([6f0c78f](https://github.com/NamesMT/home-hosted/commit/6f0c78f))
- **release:** Run the gate on a dry run, and stop trusting `!${{ inputs.dry-run }}` ([e020b33](https://github.com/NamesMT/home-hosted/commit/e020b33))

#### ⚠️ Breaking Changes

- ⚠️  Rename hh2 to hh ([add94d7](https://github.com/NamesMT/home-hosted/commit/add94d7))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.5.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.4.1...v0.5.0)

### 🚀 Enhancements

- **backups:** Skip known generated directories per entry ([9932a41](https://github.com/NamesMT/home-hosted/commit/9932a41))
- **ui:** One switch per boolean, advanced options when adding, a change review ([0e70e26](https://github.com/NamesMT/home-hosted/commit/0e70e26))
- **ui:** Let the add dialog set the lifecycle groups too ([e84c7cf](https://github.com/NamesMT/home-hosted/commit/e84c7cf))
- **noc-console:** Scrollable pages, a resizable split, and settings that stay put ([b639f17](https://github.com/NamesMT/home-hosted/commit/b639f17))
- **cli:** Ui-switch — install a UI from a release asset, a zip or a URL ([c483b91](https://github.com/NamesMT/home-hosted/commit/c483b91))
- **ui:** Create a server with only what was decided ([c321b64](https://github.com/NamesMT/home-hosted/commit/c321b64))
- **config:** Pick up a hand-edited config without a restart ([00894ea](https://github.com/NamesMT/home-hosted/commit/00894ea))

### 🩹 Fixes

- **ui:** Fill each settings block on its own, and reach every dialog footer ([45ab153](https://github.com/NamesMT/home-hosted/commit/45ab153))
- **shared:** Compare a nested patch member by value ([5346c29](https://github.com/NamesMT/home-hosted/commit/5346c29))
- **shared:** Treat a null member and a reordered key as the same value ([47d485f](https://github.com/NamesMT/home-hosted/commit/47d485f))
- **ui:** Open the event stream when authentication is off ([15dece9](https://github.com/NamesMT/home-hosted/commit/15dece9))
- **supervisor:** Never wedge an entry, and never let a tick end the daemon ([8fe4ffb](https://github.com/NamesMT/home-hosted/commit/8fe4ffb))
- **index:** End the process even if shutdown throws ([e4ebb12](https://github.com/NamesMT/home-hosted/commit/e4ebb12))
- **ports:** Never sweep a listener this panel supervises ([fd60d85](https://github.com/NamesMT/home-hosted/commit/fd60d85))
- **config:** Merge the panel defaults into a nested group key by key ([9e77c52](https://github.com/NamesMT/home-hosted/commit/9e77c52))
- **cli:** Read a bare help after a command as an option value ([c68aff0](https://github.com/NamesMT/home-hosted/commit/c68aff0))
- **auth:** Refuse a corrupt API token hash instead of throwing ([ac87da0](https://github.com/NamesMT/home-hosted/commit/ac87da0))
- **logs:** Cap the partial line a child can buffer ([7a64da1](https://github.com/NamesMT/home-hosted/commit/7a64da1))
- **api:** Describe /api/settings, cap the per-server stream, harden backups ([648f224](https://github.com/NamesMT/home-hosted/commit/648f224))
- **process:** Find a Windows shim, and expand a `~\` path ([48eca51](https://github.com/NamesMT/home-hosted/commit/48eca51))

### 💅 Refactors

- **cli:** Move dispatch and argument parsing to citty ([7215319](https://github.com/NamesMT/home-hosted/commit/7215319))

### 📖 Documentation

- Bring back the Why? section, and tip a project-specific panel port ([0d6cc50](https://github.com/NamesMT/home-hosted/commit/0d6cc50))
- **ui:** What the API does not tell a UI author ([e79f6fe](https://github.com/NamesMT/home-hosted/commit/e79f6fe))
- **agents:** A create body writes only what was decided ([9b13731](https://github.com/NamesMT/home-hosted/commit/9b13731))
- Move the topic docs into docs/ ([ea9c96f](https://github.com/NamesMT/home-hosted/commit/ea9c96f))
- The hand-edit reload, the current file tree, per-command help ([7ee2702](https://github.com/NamesMT/home-hosted/commit/7ee2702))
- **ui:** The stream gate, and partial entry bodies ([a433425](https://github.com/NamesMT/home-hosted/commit/a433425))
- **agents:** The flags, the defaults merge and the wedged stop ([12cdb73](https://github.com/NamesMT/home-hosted/commit/12cdb73))
- **uis:** A README for each UI ([badb18d](https://github.com/NamesMT/home-hosted/commit/badb18d))
- README minor ([6f707c3](https://github.com/NamesMT/home-hosted/commit/6f707c3))

### 🏡 Chore

- **media:** Regenerate the README's screenshots ([2ac0e49](https://github.com/NamesMT/home-hosted/commit/2ac0e49))
- **media:** Stop tracking the generated PNGs ([f3aa80d](https://github.com/NamesMT/home-hosted/commit/f3aa80d))
- **media:** Regenerate the tour after the UI fixes ([1eff85c](https://github.com/NamesMT/home-hosted/commit/1eff85c))
- Add the `pnpm run restart` script AGENTS.md already lists ([efcdad1](https://github.com/NamesMT/home-hosted/commit/efcdad1))
- **notifications:** The test message is not `home-hosted-2` ([36c527d](https://github.com/NamesMT/home-hosted/commit/36c527d))

### ✅ Tests

- Floor the coverage, and stop reading the shell's HHOSTED_PROJECT ([46a25e2](https://github.com/NamesMT/home-hosted/commit/46a25e2))

### 🤖 CI

- **release:** Make the tag follow a rebase and verify the notes ([363e2b8](https://github.com/NamesMT/home-hosted/commit/363e2b8))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.4.1

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.4.0...v0.4.1)

### 🩹 Fixes

- **ui:** Make numeric fields keep what was typed into them ([a32cd13](https://github.com/NamesMT/home-hosted/commit/a32cd13))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.4.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.3.0...v0.4.0)

### 🚀 Enhancements

- **auth:** API tokens, so scripts and agents can skip the login dance ([e0922f0](https://github.com/NamesMT/home-hosted/commit/e0922f0))
- **servers:** Kill whatever holds a conflicted port, from the panel ([497444f](https://github.com/NamesMT/home-hosted/commit/497444f))
- **ui:** Confirm the port kill in a popover, not an armed button ([5a21a7d](https://github.com/NamesMT/home-hosted/commit/5a21a7d))
- **config:** ⚠️  Stamp what wrote the file, tolerate newer keys, refuse broken ones ([81500f7](https://github.com/NamesMT/home-hosted/commit/81500f7))
- **servers:** Adopt a detached restart of a server instead of blocking on its port ([9d9a2e5](https://github.com/NamesMT/home-hosted/commit/9d9a2e5))
- **servers:** Split the self-restart policy into follow and reclaim ([8a50f0a](https://github.com/NamesMT/home-hosted/commit/8a50f0a))
- **cli:** An interactive init, and a README that reads in one pass ([cac355f](https://github.com/NamesMT/home-hosted/commit/cac355f))

### 🩹 Fixes

- **ui:** The live output view never re-rendered ([a2bad59](https://github.com/NamesMT/home-hosted/commit/a2bad59))
- **ui:** Make the live output actually update, and survive an older panel ([4b207e7](https://github.com/NamesMT/home-hosted/commit/4b207e7))
- **supervisor:** Publish a state frame when a resource sample lands ([87724e8](https://github.com/NamesMT/home-hosted/commit/87724e8))

### 📖 Documentation

- **agents:** Write down the compatibility policy ([6cc0427](https://github.com/NamesMT/home-hosted/commit/6cc0427))

### 🏡 Chore

- **devcontainer:** Migrate from Alpine (musl) to Arch (glibc) image ([c0a9d42](https://github.com/NamesMT/home-hosted/commit/c0a9d42))
- **media:** A demo stack that reads like one, and a panel that names itself ([1030211](https://github.com/NamesMT/home-hosted/commit/1030211))

### 🤖 CI

- **release:** Verify the publish landed, and name staging when it did not ([8cd2811](https://github.com/NamesMT/home-hosted/commit/8cd2811))
- **release:** Attest the tarball, and drop a machine-flavoured sample path ([1aaa3ec](https://github.com/NamesMT/home-hosted/commit/1aaa3ec))

#### ⚠️ Breaking Changes

- **config:** ⚠️  Stamp what wrote the file, tolerate newer keys, refuse broken ones ([81500f7](https://github.com/NamesMT/home-hosted/commit/81500f7))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

## v0.3.0

[compare changes](https://github.com/NamesMT/home-hosted/compare/v0.2.0...v0.3.0)

### 🚀 Enhancements

- **docs:** A GIF tour of the panel, from real screenshots ([42943e4](https://github.com/NamesMT/home-hosted/commit/42943e4))

### 🩹 Fixes

- **uis:** Make the custom bind selectable, and document the placeholders ([971f8ee](https://github.com/NamesMT/home-hosted/commit/971f8ee))

### 📖 Documentation

- **readme:** Tighten for a public first read, and add a fourth direction ([ecae1bb](https://github.com/NamesMT/home-hosted/commit/ecae1bb))
- **agents:** The scripts, the media pipeline and the release path ([08ad269](https://github.com/NamesMT/home-hosted/commit/08ad269))

### 🏡 Chore

- Refresh the package metadata and the CI action majors ([5f08310](https://github.com/NamesMT/home-hosted/commit/5f08310))

### 🤖 CI

- **release:** Replay the release commit if main moved during the run ([984ee6f](https://github.com/NamesMT/home-hosted/commit/984ee6f))
- **release:** Autostash and retry the release push ([c6ec3b2](https://github.com/NamesMT/home-hosted/commit/c6ec3b2))
- **release:** Give the runner a git identity, and assert the release happened ([55bff56](https://github.com/NamesMT/home-hosted/commit/55bff56))

### ❤️ Contributors

- NamesMT ([@NamesMT](https://github.com/NamesMT))

