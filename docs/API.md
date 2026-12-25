# The API

Everything the panel does goes through one HTTP API, so anything you build — a custom UI, a script,
an AI agent — can do it too. The stock UI is just one client of it.

- **Spec:** `GET /openapi/spec.json` (OpenAPI 3, no session needed), browsable at `/openapi/ui`.
- **Index:** `GET /openapi/index.json` lists public paths and methods, for example
  `{ "/api/state": ["GET"] }`. Both documents omit the private CLI and certificate channels.
  The browser shows the route index offline and loads Scalar when the CDN is reachable.
- **Under `/api`:** an agent that expects the spec beside the REST routes finds it — the paths
  `/api/openapi/{spec.json,index.json,ui}` answer `308` to the `/openapi` document. Every other route
  under `/api` needs a session or token.
- **Live data:** server-sent events on `GET /api/events`.
- **Base URL:** wherever the panel listens — `http://127.0.0.1:3999` by default.

## Authenticating

An **account** is one credential: its `id` and `secret` sign in to the panel *and* authenticate the
API.

| Client | Credential |
| --- | --- |
| A browser UI served by the panel | the `hh_session` cookie from `POST /api/auth/login` with `{ id, secret }` |
| Anything else | `Authorization: Bearer <id>:<secret>` (a value with no `:` is refused) |

```bash
home-hosted account create monitor --scope read   # prints the secret once; only a hash is stored
curl -H "Authorization: Bearer monitor:hh_…" http://127.0.0.1:3999/api/state
```

Accounts are also managed under **Global settings → Authentication** (`/api/auth/accounts`). Every account
route needs a signed-in **session** whose account holds `admin`; a bearer credential may not create,
edit or revoke one. A `401` with `code: "AUTH_REQUIRED"` means "show your login screen". A session's
lifetime is an idle timeout; a secret does not expire until it is rotated.

While no account is in force (authentication off, or on with none set yet), `/api` answers only this
machine — a loopback request with no forwarding header — or a credential. Anything else, including a
request relayed by a proxy on the same host, is `401 AUTH_DISABLED_REMOTE` (auth off) or
`401 AUTH_UNARMED` (auth on, no account). `POST /api/auth/logout` needs no credential, so a browser
whose session expired can still clear its cookie.

> [!WARNING]
> **`admin` is everything the panel's user can do** — an entry runs any command as that user. Give a
> script only the scopes it needs and revoke it when it may have leaked; the scope rules are in
> [SECURITY.md](./SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something). Creating or
> revoking an account, switching authentication off, installing a custom UI and restoring an archive
> that carries the panel's own credentials are refused to a **bearer** credential
> (`403 SESSION_REQUIRED`), so a stolen one cannot make itself permanent.

## Workspaces

Workspace-scoped routes take `?workspace=<id>`. Omitting it means the panel's default workspace; an
unknown id is `404 UNKNOWN_WORKSPACE`, never a fallback. **Query keys a route does not declare are
refused** (`400 INVALID_INPUT`, naming the key), so a typo like `?worspace=staging` never acts on the
default workspace. That includes cache-busters.

A server id is unique only inside its workspace: key anything you store by `(workspaceId, serverId)`.

Query **values** are typed, and a value outside its shape is `400 INVALID_INPUT`:

- A flag accepts `0`, `1`, `true` or `false` only (`yes`, `on` and `TRUE` are refused).
- A count is a whole decimal integer inside the route's range — `/api/logs/:id?tail=` is 50–5000,
  `/api/servers/:id/logs?limit=` is 1–100000. Out of range is refused, not clamped; leaving it out
  gets the route's default.

## Errors

Every failure is one JSON envelope with a stable `code` to branch on:

```json
{ "message": "unknown server \"web\"", "code": "UNKNOWN_SERVER", "detail": {} }
```

`detail` is present only when there is structure to report (validation issues, conflicting routes).
A refused lifecycle action (`start`, `stop`, `restart`) also carries `ok: false` and `error` (the same
text as `message`) for older clients; its `code` is one of `UNKNOWN_SERVER`, `SERVER_DISABLED`,
`SERVER_BUSY`, `PORT_IN_USE`, `DEPENDENCY_FAILED` or `ACTION_FAILED`. A dependency that is **up but
unhealthy** does not refuse the dependent: the panel logs `starting anyway` and starts it.

Status codes: `400` bad input (including a body that is not JSON), `401` no credential, `403`
forbidden for this credential or origin, `404` unknown id, `409` the entry cannot do that now (or
`CONFIG_CHANGED_ON_DISK`: the config file was edited since the panel read it — retry), `413` too
large, `421` unknown host, `502` the reverse-proxy engine or its download failed. A path under `/api`,
`/_hh` or `/openapi` that matches no route — or any non-`GET` that matches none — is `404 NOT_FOUND`
in the same envelope, never the UI's `index.html`. One exception: on a panel with an account, a
path under `/api` other than the session routes and the `/api/openapi/*` shims is refused as `401
AUTH_REQUIRED` before routing can answer `404`. A miss under `/api` also carries `detail.routes`,
naming `/openapi/index.json`, because a guessed route name is the usual cause.

### Every code

<details>
<summary>The full catalogue (also served as <code>errorCodes</code> by <code>GET /api/meta</code>)</summary>

| `code` | status | meaning |
| --- | --- | --- |
| `INVALID_INPUT` | 400 | the body, query or path did not validate; `detail` lists the fields |
| `ID_MISMATCH` | 400 | a `PUT` body's `id` does not match the path id |
| `NOT_FOUND` | 404 | no route matches this method and path |
| `PAYLOAD_TOO_LARGE` | 413 | the request body was larger than the panel accepts (1 MB, or the route's own ceiling for an upload) |
| `LENGTH_REQUIRED` | 411 | the request body was chunked, so its size could not be checked before reading it — send a `Content-Length` |
| `INTERNAL_ERROR` | 500 | a failure with no more specific code; the panel logged it |
| `DETAILED_ERROR` | 500 | a `DetailedError` thrown without a code — a bug in the panel |
| `HTTP_EXCEPTION` | 500 | a refusal from the HTTP framework itself; the status line carries its real status |
| `AUTH_REQUIRED` | 401 | no valid session or token; show the login screen |
| `AUTH_UNARMED` | 401 | authentication is on but no password is set, and the caller is not this machine |
| `AUTH_DISABLED_REMOTE` | 401 | authentication is off and the caller is not this machine (a proxy counts) |
| `LOGIN_FAILED` | 401 | a sign-in failed: wrong id or secret (401), or no account can sign in yet (409) |
| `LOGIN_THROTTLED` | 429 | too many failed sign-ins; wait for `Retry-After` (also `detail.retryAfterMs`). Older panels sent `LOGIN_FAILED` with the same 429 |
| `SESSION_REQUIRED` | 403 | this operation needs a signed-in session, not a bearer credential (this machine passes while authentication is off or has no account) |
| `TOKEN_SCOPE` | 403 | the account's scopes do not cover this route, or its workspace or server limit excludes it — `detail` names what it needed and what it holds |
| `UNKNOWN_JOB` | 404 | no job has that id in this workspace |
| `UNKNOWN_JOB_RUN` | 404 | that job has no run with this id; only its last 50 runs are kept |
| `JOB_EXISTS` | 409 | a job with that id already exists |
| `JOB_RUNNING` | 409 | that job is already running |
| `INVALID_JOB` | 400 | the job would not be runnable |
| `INVALID_CONFIG` | 400 | the jobs file could not be read, and was left untouched |
| `NO_DEPLOY` | 400 | the server has no `deploy` steps to run |
| `DEPLOY_RUNNING` | 409 | a deploy is already running for that server |
| `DEPLOY_FAILED` | 409 | a deploy step failed — the previous process is still running; `detail` [describes the step](#a-failed-deploy-step) |
| `ACCOUNT_EXISTS` | 409 | an account with that id already exists |
| `UNKNOWN_ACCOUNT` | 404 | no account has that id |
| `CANNOT_REVOKE_SELF` | 400 | that is the account making the request |
| `LAST_ACCOUNT` | 400 | the last account that can sign in; revoking it would lock the panel |
| `LAST_ADMIN` | 400 | the last enabled account with `admin`; taking it away would leave no one able to manage accounts from the panel |
| `CURRENT_PASSWORD_WRONG` | 401 | `currentSecret` was incorrect (the code keeps its older name) |
| `EXPOSED_WITHOUT_PASSWORD` | 400 | this would expose the panel with authentication off or no password |
| `EXPOSURE_BLOCKED` | 400 | the listener change would expose the panel without auth and a custom secret |
| `PROXY_EXPOSURE_BLOCKED` | 400 | a proxy route to the panel would expose it without auth and a custom secret |
| `CROSS_ORIGIN` | 403 | a cookie-authenticated write from another origin |
| `HOST_NOT_ALLOWED` | 421 | the `Host` header names a host this panel does not answer to |
| `INVALID_TOKEN` | 403 | the local `/_hh` token does not match `run.json` |
| `NOT_LOOPBACK` | 403 | this local-only operation was called from another machine |
| `METHOD_NOT_ALLOWED` | 405 | `/api/mcp` answers POST only: it opens no stream and keeps no session |
| `INVALID_SETTINGS` | 400 | the settings patch was rejected by the store |
| `CONFIG_CHANGED_ON_DISK` | 409 | the config file was edited since the panel read it; it reloads, so retry |
| `UNKNOWN_CHANGE` | 404 | no config change has that id; only the last 200 of each history are kept |
| `CHANGED_SINCE` | 409 | the setting an undo would put back changed again since; `detail.paths` names it |
| `UNKNOWN_WORKSPACE` | 404 | `?workspace=` names no workspace this panel has |
| `SERVER_EXISTS` | 409 | a server with this id already exists in the workspace |
| `INVALID_SERVER` | 400 | the store refused the entry as written; the message names the field |
| `WORKSPACE_EXISTS` | 409 | a workspace with that id already exists |
| `INVALID_WORKSPACE` | 400 | the workspace registry refused the change (a bad id or label, or removing the only workspace) |
| `UNKNOWN_SERVER` | 404 | no server has that id in the workspace |
| `SERVER_DISABLED` | 409 | the entry is switched off (`enabled: false`) |
| `SERVER_BUSY` | 409 | a stop, or the same action, is already in flight |
| `PORT_IN_USE` | 409 | the port asked for is held: an entry's that could not be freed, or a new one for the panel |
| `FREE_PORT_FAILED` | 409 | the port could not be freed: nothing holds it, or the holder is supervised by this panel |
| `DEPENDENCY_FAILED` | 409 | an entry in `dependsOn` could not be started |
| `ACTION_FAILED` | 409 | a lifecycle refusal none of the more specific codes describes |
| `UNKNOWN_ORPHAN` | 404 | no orphaned process is running under that id |
| `ORPHAN_SURVIVED` | 409 | an orphaned process ignored the stop |
| `UNKNOWN_LOG_FILE` | 404 | that file is not one of this entry's log rotations |
| `CURSOR_OUT_OF_RANGE` | 400 | an `?after=`/`?before=` log cursor is older than the lines this route reads; download the log file for the full history |
| `INVALID_PROXY` | 400 | the proxy configuration failed validation; `detail` lists the problems |
| `PROXY_DISABLED` | 400 | the reverse proxy is switched off |
| `PROXY_ROUTE_UNKNOWN` | 404 | no proxy route has that id |
| `PROXY_CERT_NOT_MANAGED` | 400 | that host is not one a CA issues for, so there is no certificate to retry |
| `PROXY_CERT_RETRY_LAST_ROUTE` | 409 | that is the only route on its name; the certificate could not be dropped for a retry |
| `PROXY_TLS_IN_USE` | 400 | that certificate is still used by a route |
| `PROXY_PORT_IN_USE` | 409 | a proxy port is held by something else; `detail.holders` names them |
| `PROXY_CONFIG_REJECTED` | 400 | the engine refused the generated configuration |
| `PROXY_NO_PREVIOUS` | 400 | there is no earlier engine configuration to revert to |
| `PROXY_NO_ADMIN_PORT` | 500 | no free loopback port was found for the engine admin endpoint |
| `INVALID_CERTIFICATE` | 400 | an uploaded PEM pair was rejected |
| `UNKNOWN_ENGINE` | 500 | the configured proxy engine name is not one this panel implements |
| `ENGINE_MISSING` | 400 | the proxy engine is not installed yet |
| `ENGINE_NOT_RUNNING` | 400 | the proxy engine is not running |
| `ENGINE_NOT_READY` | 502 | the engine started but never answered on its admin endpoint |
| `ENGINE_UNREACHABLE` | 502 | the engine admin endpoint did not answer |
| `ENGINE_ALREADY_RUNNING` | 409 | an engine is running whose admin endpoint the panel does not know |
| `ENGINE_BUSY` | 409 | the engine is running, so it cannot be replaced |
| `ENGINE_INTEGRITY` | 409 | the installed engine binary is not the one the panel downloaded |
| `ENGINE_MODULE_NOT_INSTALLED` | 400 | the engine module is not available in this install |
| `ENGINE_DOWNLOAD_FAILED` | 502 | the engine download or its verification failed |
| `ENGINE_DOWNLOAD_UNTRUSTED` | 502 | the engine download did not come from where it should |
| `INVALID_ENGINE_VERSION` | 400 | that is not a version of this engine |
| `UNSUPPORTED_PLATFORM` | 400 | the engine has no build for this platform/architecture |
| `BACKUP_FAILED` | 400 | the archive could not be written |
| `BACKUP_NOT_FOUND` | 404 | no archive has that name |
| `OFFSITE_UNAVAILABLE` | 409 | off-site copies are switched off, or that archive is already being copied |
| `BACKUP_PASSWORD_IN_USE` | 409 | automatic backups are encrypted with that password; switch the encryption off first |
| `MISSING_ARCHIVE` | 400 | a restore needs a backup name or an uploaded file |
| `INVALID_INCLUDE` | 400 | an upload's `include` field is not a JSON array of item ids |
| `INVALID_EXCLUDE` | 400 | an upload's `exclude` field is not a JSON array of item ids |
| `MISSING_FILE` | 400 | the multipart body carried no `file` field |
| `MISSING_NAME` | 400 | a restore needs `name` (or `from`) |
| `NAME_AND_FROM` | 400 | a restore takes `name` or `from`, not both |
| `FROM_NOT_ABSOLUTE` | 400 | `from` must be an absolute path |
| `RESTORE_FAILED` | 400 | the restore plan could not be applied; `detail` names the items |
| `RESTORE_IN_PROGRESS` | 409 | a restore is already running |
| `INVALID_UI` | 400 | the uploaded UI zip was rejected |
| `UPLOAD_TOO_LARGE` | 413 | the upload is larger than the limit |
| `CONFIG_COPY_CONFLICT` | 400 | a directory could not be copied over a non-directory |
| `TELEGRAM_TOKEN_REJECTED` | 400 | Telegram did not accept the bot token |
| `TELEGRAM_LIST_FAILED` | 400 | listing chats from Telegram failed |
| `TELEGRAM_SEND_FAILED` | 400 | the test message could not be delivered through Telegram |
| `WEBHOOK_SEND_FAILED` | 400 | the test webhook could not be delivered |
| `UNKNOWN_DESTINATION` | 404 | no notification destination has that id in this workspace |
| `INVALID_DDNS` | 400 | the DDNS configuration failed validation; `detail` lists the problems |
| `INVALID_DDNS_CREDENTIALS` | 400 | the DDNS account credentials were rejected by their provider |
| `UNKNOWN_DDNS_PROVIDER` | 400 | no DDNS provider has that id |
| `NOT_WSL` | 400 | the temperature bridge is WSL2-only |
| `WINDOWS_DRIVE_MISSING` | 400 | the Windows drive is not mounted where the helper must be written |
| `SCRIPT_WRITE_FAILED` | 400 | the temperature helper could not be written |
| `LIBRARY_INSTALL_FAILED` | 400 | LibreHardwareMonitor could not be installed |

</details>

### A failed deploy step

`POST /api/servers/:id/deploy` answers `409 DEPLOY_FAILED` when a step fails, and `detail` says which one:

```json
{ "step": 2, "steps": 3, "command": "pnpm build", "exitCode": 1, "output": ["src/a.ts: error", "build failed"] }
```

- `exitCode` is absent when the step was killed or did not start; `timedOut` is `true` when it ran out of time.
- `output` is the step's own last lines, [bounded and masked](./SERVERS.md#when-a-step-fails), oldest first.
  Treat it as untrusted text that may still hold a secret. A caller that may not read this server's logs
  gets `outputHidden: true` instead.
- `detail` is absent from an older panel, and when the deploy was stopped rather than failed.
- In the TypeScript client it is `error.detail` on the `HomeHostedError`, typed as `DeployFailure`.

## Endpoints

✅ takes `?workspace=<id>`; everything else is panel-wide. The spec documents every `/api`
and `/healthz` operation with its body and responses.

| Endpoint | What it is | |
| --- | --- | --- |
| `GET /api/state` | the whole snapshot: settings, every workspace and server, host vitals. An account with a `workspaces` limit gets only its own workspaces | |
| `GET /api/meta` | what this panel is and what this credential may not do ([below](#what-this-panel-is)) | |
| `GET /api/events` | the live feed ([below](#live-events)), narrowed for a limited account like `/api/state` | ✅ optional |
| `GET`/`POST /api/workspaces`, `PATCH`/`DELETE /api/workspaces/:id` | the workspace registry. `GET` narrows to the workspaces a limited account names | |
| `GET`/`POST /api/servers` | one workspace's entries. A create answers an optional `warnings` list when the entry cannot start as written (`command` holding a whole command line) | ✅ |
| `GET`/`PUT`/`PATCH`/`DELETE /api/servers/:id` | one entry. `PUT` is create-or-replace (201, then 200); its body must repeat the path `id` (`400 ID_MISMATCH` otherwise, never a rename). `DELETE` stops the entry first and keeps it when the stop fails (`409`, with the lifecycle `code`). See `restartRequired` below | ✅ |
| `PUT /api/servers/:id/secrets` | `{ set?, unset? }` — the entry's secret environment values, write-only. A name the entry does not declare in `secretEnv` is refused | ✅ |
| `POST /api/servers/:id/{start,stop,restart,free-port,clear-logs}` | lifecycle; `free-port` asks whatever holds the port to stop (a supervised holder is refused) | ✅ |
| `POST /api/servers/:id/deploy` | run the entry's `deploy` steps, then restart. **Waits** for the steps, up to their own `timeoutMs`; `?wait=false` answers `202` instead, which suits a client with a shorter limit (Node's `fetch` gives up after 5 minutes). `ok: true` means the steps ran, and `restart` says what followed: `{ outcome: "started" \| "refused" \| "skipped", error?, startedAt? }`. Started is not healthy yet: read the server (`NO_DEPLOY`, `DEPLOY_RUNNING`, `DEPLOY_FAILED`) | ✅ |
| `POST /api/servers/orphans/:id/stop` | stop a process the panel started that no entry claims any more (listed on the workspace view) | ✅ |
| `POST /api/servers/{start-all,stop-all}` | the whole workspace (`?withPersistent=true` includes persistent entries) | ✅ |
| `GET /api/servers/:id/logs?limit=` | the in-memory buffer (1–100000 lines) | ✅ |
| `GET /api/servers/:id/stream` | one server's SSE: `server` frame, then its last 200 `log` lines, then live frames | ✅ |
| `GET /api/logs`, `/api/logs/:id?tail=&search=&stream=&after=&before=`, `DELETE /api/logs/:id`, `/api/logs/:id/download?file=` | log files on disk. `tail` is 50–5000; `stream` filters `stdout`/`stderr`/`system`; `file` names one rotation (`404 UNKNOWN_LOG_FILE` otherwise). `after`/`before` are **log cursors**, exclusive on both ends: pass back a line's `cursor` (`<ts>:<n>`, the `n`th line of millisecond `ts`) and paging neither repeats nor skips a line. **Not** the `?since=<seq>` of the event streams: here `?since=` is the older name for `?after=`, and a bare `<ts>` stands for that whole millisecond. A cursor older than the readable window is `400 CURSOR_OUT_OF_RANGE` | ✅ |
| `GET /api/config-history`, `POST /api/config-history/:id/undo` | what changed in a workspace's servers, jobs and settings, and undoing one change ([CLI.md](./CLI.md#undoing-a-config-change)). `changedSince` lists what an undo would discard (`409 CHANGED_SINCE`). The undo runs the matching routes as the caller | ✅ |
| `GET /api/settings/history`, `POST /api/settings/history/:id/undo` | the same for the panel-wide settings and the reverse proxy | |
| `GET`/`PATCH /api/settings` | panel-wide settings: listener, auth, TLS, host vitals, backups ([off-site copies](./BACKUPS.md#a-copy-off-the-machine) too), UI | |
| `GET`/`PATCH /api/settings/workspace` | server defaults, log retention, notifications | ✅ |
| `GET`/`PUT /api/ddns`, `PUT`/`DELETE /api/ddns/credentials/:id`, `POST /api/ddns/check` | dynamic DNS | ✅ |
| `PUT`/`DELETE /api/notifications/destinations/:id/token`, `POST …/{test,detect-chats}`, `POST /api/notifications/test-webhook` | notification credentials and test sends | ✅ |
| `GET`/`PATCH /api/proxy`, `POST /api/proxy/{engine,start,stop,apply,revert}`, `POST /api/proxy/routes/:id/retry-certificate`, `PUT`/`DELETE /api/proxy/certificates/:id` | the reverse proxy ([REVERSE_PROXY.md](./REVERSE_PROXY.md)). A limited account sees only its own workspaces' routes and DNS accounts; a `PATCH` row naming another workspace, or a changed or new row naming none (`panel`/`external`), is `403 TOKEN_SCOPE`; the rows it may not touch stay where they are. A `PATCH` or engine install that saved but the engine did not apply answers `200` with `applyError` | |
| `GET`/`POST /api/backups`, `DELETE /api/backups/:name`, `POST /api/backups/restore`, `POST /api/backups/:name/copy`, `GET /api/backups/:name/download` | archives; `copy` answers `202` and sends one [off the machine](./BACKUPS.md#a-copy-off-the-machine) again; `GET` is the selection model, fetch it when a dialog opens. A restore only plans unless `?confirm=true` | |
| `PUT`/`DELETE /api/settings/backup-password` | the automatic backups' password; write-only, `backups.schedulePasswordSet` says whether one is stored | |
| `POST`/`DELETE /api/settings/ui`, `POST`/`DELETE /api/settings/tls` | install a UI zip / a PEM pair | |
| `POST /api/auth/login`, `GET /api/auth/session`, `POST /api/auth/logout` | the session | |
| `DELETE /api/auth/password` | switch authentication off (session only; the accounts stay on disk) | |
| `GET`/`POST /api/auth/accounts`, `PATCH`/`DELETE /api/auth/accounts/:id` | the accounts (admin session only; a new secret is shown once). See [account scopes and limits](./SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something). `servers` limits direct starts, stops, restarts and deploys across allowed workspaces; `[]` allows none, `null` on patch lifts the limit. The list carries `scopes: [{ scope, workspaceLimited }]`. `scopes` is never empty. A `DELETE`, or a `PATCH` that disables an account or takes its `admin`, refuses the account making the request (`CANNOT_REVOKE_SELF`), the last one that can sign in (`LAST_ACCOUNT`) and the last enabled admin (`LAST_ADMIN`); a duplicate id is `409 ACCOUNT_EXISTS`, any other refused value `400 INVALID_INPUT`. Each route's requirement is published in the spec as `x-required-scope` | |
| `POST /api/auth/accounts/me/secret` | change **your own** secret: `{ currentSecret, newSecret }`, both required (a missing `currentSecret` is `400 INVALID_INPUT`, a wrong one `401 CURRENT_PASSWORD_WRONG`); keeps the session that made the change | |
| `GET`/`POST /api/jobs`, `GET`/`PATCH`/`DELETE /api/jobs/:id` | a workspace's [jobs](./JOBS.md): commands run on demand or on a schedule | ✅ |
| `POST /api/jobs/:id/run` | start a run now: `202 { runId }`. `?wait=true` holds up to 30 s for `200 { runId, run }`; a failed run is still a `200`, its `outcome` is the answer. A run already going is `409 JOB_RUNNING` | ✅ |
| `POST /api/jobs/:id/stop` | end the run in flight and wait for it; `{ stopped: false }` when nothing ran | ✅ |
| `GET /api/jobs/:id/runs`, `GET /api/jobs/:id/runs/:runId` | the last 50 runs, newest first; one run with the lines it wrote | ✅ |
| `GET /api/jobs/:id/log` | a job's own log; takes a server log's `tail`/`search`/`stream` and `after`/`before` cursors | ✅ |
| `PUT /api/jobs/:id/secrets` | a job's secret environment values, write-only, names declared in `secretEnv` only | ✅ |
| `GET`/`POST`/`DELETE /api/host/temperature` | the WSL2 temperature bridge: status, install, remove (`supported: false` off WSL — hide the control) | |
| `GET /api/audit?limit=` | who changed what, newest first (1–1000 entries, default 200). Needs `admin` and no workspace limit ([SECURITY.md](./SECURITY.md#who-changed-what)) | |
| `GET /api/metrics` | Prometheus text ([below](#metrics)) | |
| `GET /healthz` | **no credential**: `200`/`503` and uptime; per-server counts with a credential or the local `run.json` token; to a caller on this machine, `home` — a fingerprint of the state directory | |

An entry body is **partial**: send only the fields the person chose, and the workspace's server
defaults fill the rest. Sending a default explicitly freezes it against later default changes.

**A create or `PUT` writes config; the running process keeps what it was started with.** The server
view's optional `restartRequired` is `true` while a running process predates a change to `command`,
`args`, `cwd`, `env`, `envFile`, `secretEnv`, `dataEnvs`, `port`, `bind`, `persistent` or `stop`.
Every other field takes effect live.

While an entry is `crashed` or in `backoff`, the view's optional `lastStderr` carries the last few
lines the failed run wrote to stderr (oldest first), so a client can show the cause beside
`lastError` without reading the log.

## The local channel: `/_hh`

`/_hh` is what the CLI talks to when a panel is already running on this machine (`down`, `start`,
`stop`, `backup`, `job run`, …). The local MCP bridge uses it too. Calls use HTTP or HTTPS on the panel
listener. The panel checks both conditions below before validating a local command.

- **Loopback only** — a loopback peer with no forwarding headers, otherwise `403 NOT_LOOPBACK`.
- **The `run.json` token** — `$HHOSTED_HOME/.hh/run.json` (0600, written at boot) carries a token, sent
  as `x-home-hosted-token` and checked before any body is read (`403 INVALID_TOKEN`). It has no
  scopes: it is the panel's own key, not a credential to hand to anything.

```bash
# run.json carries the token and the port the panel actually bound.
HH="$HOME/.home-hosted/.hh"
TOKEN=$(node -e "process.stdout.write(require('$HH/run.json').token)")
PORT=$(node -e "process.stdout.write(String(require('$HH/run.json').port))")
curl -sS -H "x-home-hosted-token: $TOKEN" "http://127.0.0.1:$PORT/_hh/usage"
```

For a persistent process tree, `/_hh/usage` and `home-hosted usage --json` include optional
`application` and `nanny` objects alongside the combined readings. The same pair appears under
`server.resources` in state snapshots. Each has `rssBytes`, `processes` and `cpuPercent` (null until
available). The application includes all descendants of the nanny. These fields are absent for
container readings and processes without a known nanny. Use the combined values for totals.

`/_hh/api/*` forwards to the matching `/api` route, with every scope. `edit`, `rm`, `show`, `job
add|edit|rm` and `workspace` use it, so the route's own validation and refusals apply to them.

**Reach for `/api` unless you are the CLI**: an account does everything `/_hh` does, over a
credential you can scope and revoke.

## What this panel is

`GET /api/meta` answers in one request what a client would otherwise probe for:

```json
{
  "version": "0.13.0",
  "apiVersion": 1,
  "credential": { "kind": "token", "name": "monitor" },
  "actor": "agent",
  "refused": ["password.clear", "password.first", "auth.disable", "token.generate", "token.revoke", "ui.install", "restore.credentials"],
  "features": { "proxy": true, "ddns": false, "temperature": false },
  "errorCodes": ["INVALID_INPUT", "ID_MISMATCH", "…"],
  "events": ["hello", "log", "ping", "server", "state"]
}
```

- **`version`** is the release running; **`apiVersion`** the response-shape version (`1` today).
- **`credential.kind`** is `session` (a browser cookie), `token` (a bearer credential; `name` is the
  account's label) or `local` (no account in force, and the caller is this machine). `actor` is how a
  history event names it (`user`, `agent`).
- Send **`x-home-hosted-client: <name>`** to label your calls in history and the audit log
  (`GET /api/audit`, `admin`). A label is a hint, not an identity: see
  [Who changed what](SECURITY.md#who-changed-what).
- **`refused`** lists the actions this credential may **not** take — the moves that would let a
  stolen bearer credential take the panel over. It is empty for a session and for `local`. It is not
  a measure of reduced authority: an `admin` credential can still run any command through an entry.
- **`features`** says whether each optional subsystem is switched on **now** (`ddns` if any workspace
  has it enabled, `temperature` if a temperature command is configured). Do not cache it across a
  settings save.
- **`errorCodes`** is the whole catalogue above; **`events`** the `event:` names streams send.

`GET /api/auth/session` carries the same `credential` field. Its `defaultPassword` is **absent**,
never `null`: the first-run secret is shown on the machine that started the panel, never over the API.

## Live events

`GET /api/events` is a standard SSE stream. Browsers use `EventSource` (cookie auth); anything else
reads it with a streaming `fetch` and the bearer header.

Every frame except `ping` carries one JSON object in `data` with a `type` field that repeats the
`event:` name, so a client can switch on the parsed object alone.

| `event:` | `data:` |
| --- | --- |
| `hello` | `{ type: "hello", ts, state }` — always first: the complete snapshot |
| `state` | `{ type: "state", ts, state }` — something changed |
| `server` | `{ type: "server", ts, workspaceId, serverId, server }` — one entry |
| `log` | `{ type: "log", ts, workspaceId, serverId, lines }` — new output |
| `ping` | the current time in ms (a bare number, not JSON), every 15 s |

Query: `?workspace=<id>` narrows `server`/`log` frames to one workspace, `&serverId=<id>` to one
server of it (of the **default** workspace when `workspace` is omitted), and `?logs=0` drops log
frames. Naming a workspace or server that does not exist is a `404` before the stream opens. Asking
for a server in a workspace outside the credential's limit is `403 TOKEN_SCOPE` whether or not that
id exists.

A stream is re-authorised on every ping and whenever credentials change (sign-out, a secret rotated,
auth settings saved); once the caller would no longer be let in, the panel ends it. The re-check does
not keep an idle session alive. A slow client never makes the panel buffer without bound: queued
`state` and `server` frames are replaced by newer ones, and log frames are dropped once too many are
waiting — treat every snapshot as complete and logs as best-effort.

`state.settingsError` is `{ message, path }` while the panel-wide `settings.json` cannot be applied
(the running settings are kept), `null` when it is fine, and absent on an older panel. A workspace's
own config problem is `configError` on that workspace.

`state.update` is present only while `control.updateCheck` is on: `{ available, latest, releaseUrl,
checkedAt, error, notes, notesOmitted }`. `notes` lists `{ version, text }` actions the upgrade needs; the
text comes from the npm registry, so **render it as plain text, never as HTML or Markdown**.

### Resuming a stream

Every frame carries an `id:`, the panel-wide sequence number. The opening frame also sends
`retry: 3000` (the reconnect delay, in ms). A reconnecting client says where it got to with the
`Last-Event-ID` header (an `EventSource` does this by itself) or `?since=<seq>` (a `fetch` reader);
`?since=` wins if both are present, and a non-numeric `Last-Event-ID` starts a fresh stream. (This
`since` is an event sequence; the log history route's cursors are `?after=`/`?before=`.)

A resumed stream sends **one current snapshot first** (`hello`, or `server` on a per-server stream),
whose `id:` is your resume point, **then** the buffered `log` frames published after it, oldest first:

- Apply the snapshot as state, and the replay to your log buffer only.
- `hello`, `state` and `server` frames are never replayed, and you need not refetch `/api/state` after
  a successful resume.
- Only the last 200 `log` frames (at most 256 KB) are kept, so a long absence loses log lines, never
  state. `/api/logs/:id?after=` and `/api/logs/:id/download` have the full history.

A fresh per-server stream (`GET /api/servers/:id/stream`) is seeded with the entry's last 200
buffered lines; a resumed one replays from the sequence instead, so no line arrives twice.

## Metrics

`GET /api/metrics` is Prometheus text behind the same credential as every `/api` route. Every series
is a gauge; none ends in `_total`. A series with no reading is **absent**, never `0` — do not let a
dashboard fill gaps with zero. Host series go absent when sampling is off, when the last sample is
more than three intervals old, and per reading when the platform cannot take it (Windows has no load
average); the state frame names those in `host.unmeasured`.

- `hh_host_cpu_used_percent` (0–100) is the CPU figure to alert on; `hh_host_load1_per_cpu` is
  runnable tasks per core.
- `hh_server_restarts` is the current crash streak (reset by a manual start): compare it directly,
  not through `rate()`.
- `hh_server_uptime_ratio_24h` is measured over the time the panel observed the server, so one added
  ten minutes ago and up throughout reads `1`.

## Compatibility

- Fields are only ever **added** to responses and frames, and a new field is optional — ignore what
  you do not know. Event names do not change.
- Request bodies are strict: an undeclared key is a `400`.
- `apiVersion` in `GET /api/meta` changes only for a change an older client cannot read.

## The TypeScript client

`home-hosted/client` ships in the package: a small runtime over `hono/client`, typed from the panel's
own route table — every path, parameter, body and response — plus the event stream.

```ts
import { createClient, HomeHostedError } from 'home-hosted/client'

// `token` is an account's `<id>:<secret>`
const hh = createClient({ baseUrl: 'http://127.0.0.1:3999', token: process.env.HH_TOKEN })

const { servers } = await hh.json(hh.api.servers.$get({ query: { workspace: 'default' } }))
await hh.json(hh.api.servers[':id'].restart.$post({ param: { id: 'web' }, query: {} }))

for await (const frame of hh.events({ workspace: 'default', logs: false })) {
  if (frame.type === 'server')
    console.log(frame.serverId, frame.server.status) // narrowed by `type`
}
```

`hh.json(...)` returns the body or throws a `HomeHostedError` (`status`, `code`, `detail`). `hh.api`
is the raw Hono client rooted at `/api`; `hh.rpc` is the same client at the root
(`hh.rpc.healthz.$get()`). Pass `fetch` to use your own. With a `token`, `createClient` refuses a
plain-`http` `baseUrl` that is not this machine (`localhost`, `127.x`, `::1`); use https, or pass
`allowInsecureToken: true` for a network you trust end to end. Types such as `AppState`, `ServerView`
and `SseMessage` are exported too. Use the client from the same release as the panel.

## Generating a client in another language

```bash
pnpm dlx openapi-typescript http://127.0.0.1:3999/openapi/spec.json -o src/home-hosted.d.ts
```

Any OpenAPI generator works: the document declares `bearerAuth` and gives every error a body and
every 2xx a schema.

## For an AI agent

Give it a scoped account, `/openapi/spec.json`, `home-hosted status --json` (where everything lives)
and [SERVERS.md](./SERVERS.md) (how an entry is declared) — or the MCP server below, or the skill
`home-hosted skills` installs ([CLI.md](./CLI.md#teaching-the-agents-on-this-machine)).

### MCP

`POST /api/mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server (Streamable
HTTP), for an MCP client that connects over HTTP. On this machine, `home-hosted mcp` serves the same
tools over stdio ([CLI.md](./CLI.md#mcp)).

```json
{
  "mcpServers": {
    "home-hosted": {
      "type": "http",
      "url": "http://127.0.0.1:3999/api/mcp",
      "headers": { "Authorization": "Bearer agent:hh_…" }
    }
  }
}
```

- **The credential decides.** `tools/list` offers only the tools its
  [scopes](./SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something) permit, and the discovery
  instructions follow them too, so cache both privately. Each call runs the matching `/api` route as that
  caller: workspace and server limits, validation and history apply exactly as over plain HTTP.
- **One JSON-RPC message per POST, answered with `application/json`.** A notification is `202` with no
  body. No stream and no session: `GET` and `DELETE` are `405 METHOD_NOT_ALLOWED`.
- **Both protocol eras.** `2026-07-28`: send `_meta["io.modelcontextprotocol/protocolVersion"]`;
  `server/discover` describes the server; `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name`, when
  sent, must match the body (`400`, `-32020`); an unsupported version is `400`, `-32022`. `2024-11-05`
  to `2025-11-25`: `initialize` negotiates the version and `ping` answers.
- A tool's failure — bad arguments, a refusal, a missing scope — is a result with `isError: true`
  and the API's message and code, so the model can read it and retry.
