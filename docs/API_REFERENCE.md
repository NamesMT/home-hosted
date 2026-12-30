# API reference

<!-- Generated from the code by `pnpm run docs:api`. Edit the route's `describeRoute` or `src/shared/error-codes.ts` instead. -->

Every endpoint and error code. How to use them, with the live events and the TypeScript client, is in
[API.md](./API.md); the full bodies and answers are in the panel's own spec, `GET /openapi/spec.json`.

## Endpoints

✅ takes `?workspace=<id>`; everything else is panel-wide. **Scope** is what an account needs
([the scopes](./SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something)); `—` needs no credential.

### panel

Panel state and health.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `GET /api/state` | Full snapshot of the panel. Settings, every workspace and server, host vitals. An account with a `workspaces` limit gets only its own workspaces. | `read` |  |
| `GET /api/meta` | What this panel is, which credential answered, and what it may not do. Answers in one request what a client otherwise probes for one by one: the release and API version, the credential in use, the actions that credential is refused, which optional subsystems are switched on, every error code, and the SSE event names. | `read` |  |
| `GET /api/events` | Panel state and log frames as server-sent events. Narrowed for an account with a `workspaces` limit, like `GET /api/state`. Every frame carries an `id:` sequence. Reconnect with `Last-Event-ID` (or `?since=<seq>`) to replay the buffered `log` frames after one current snapshot. Query: `since`, `logs`, `serverId`. | `read` | ✅ |
| `GET /api/settings` | The panel-wide settings: listener, host vitals, backups and UI. | `read` |  |
| `PATCH /api/settings` | Edit the panel-wide settings: listener, host vitals and backups. | `config` |  |
| `POST /api/settings/ui` | Replace the panel UI with an uploaded static build. | `admin` |  |
| `DELETE /api/settings/ui` | Go back to the stock UI. | `admin` |  |
| `GET /api/settings/workspace` | One workspace's own settings: server defaults, logs and notifications. | `read` | ✅ |
| `PATCH /api/settings/workspace` | Edit one workspace's server defaults, logs and notifications. Pass `?ifDestinations=` with `notifications.destinationsTag` from `GET /api/settings/workspace` to refuse overwriting concurrent destination changes (`409 CONFIG_CHANGED_ON_DISK`). Query: `ifDestinations`. | `config` | ✅ |
| `GET /api/settings/history` | What changed in the panel-wide settings and the reverse proxy, newest first. | `config` |  |
| `POST /api/settings/history/:id/undo` | Undo one change to the panel-wide settings or the reverse proxy. Takes back only what that change set; later changes to anything else stay. It runs the matching routes as you, so their scopes and refusals apply. Undoing an added server stops and removes it; secret values are never kept, so a brought-back entry needs them set again, and it goes to the end of the list. The undo is a change of its own, which can be undone. | `config` |  |
| `GET /api/host/temperature` | Whether the WSL temperature bridge is set up, and what it last read. `supported: false` anywhere but WSL2: hide the control. | `read` |  |
| `POST /api/host/temperature` | Write the WSL helper script and point the temperature command at it. Query: `download`. | `config` |  |
| `DELETE /api/host/temperature` | Stop using the helper and delete it. | `config` |  |
| `GET /api/metrics` | Prometheus text for whatever scrapes the panel. | `read` |  |
| `GET /api/audit` | Every change asked for over the API, the CLI and MCP, newest first. `limit` is 1 to 1000, 200 by default. An account with a `workspaces` limit is refused. `account` is the account that was authenticated. `client` is what the caller calls itself, which anyone can set. Values are never recorded, only the names of changed fields. Query: `limit`. | `admin` |  |
| `GET /healthz` | Liveness for monitors — no session required. Per-server counts are added for a credential or the local `run.json` token, and `home`, a fingerprint of the state directory, for a caller on this machine. | — |  |

### servers

The processes being supervised.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `POST /_hook/deploy/:workspace/:id` | Deploy a server because its repository was pushed to (signed by the Git host). For a webhook of GitHub, a host that signs as it does (`X-Hub-Signature-256`), Gogs or GitLab, signed with the secret from `PUT /api/servers/:id/deploy-hook`. Answers before the deploy ends; the server's log and history say how it went. | — |  |
| `GET /api/servers` | Every supervised server in one workspace, with its live state. Check `fileError` before treating a missing entry as absent. Invalid workspace settings or server configuration can leave the inventory incomplete or stale. | `read` | ✅ |
| `POST /api/servers` | Add a server to a workspace. The answer has an optional `warnings` list when the entry cannot start as written (`command` holding a whole command line). | `config` | ✅ |
| `PUT /api/servers/:id` | Create or replace one entry (idempotent). The body is the whole entry and must repeat the path `id` (`400 ID_MISMATCH` otherwise, never a rename). `201` when it created, `200` when it replaced. | `config` | ✅ |
| `GET /api/servers/:id` | One server. `config` is the entry, beside its live `status`, `health` and `lastError`. `restartRequired: true` means the process still runs with older settings. | `read` | ✅ |
| `PATCH /api/servers/:id` | Edit a server. Send only the fields to change. Pass `?dryRun=true` to validate and return `previewId` without saving, then pass it as `?ifPreview=` to reject a stale edit with 409 STALE_PREVIEW. `restart`, `health` and `stop` merge key by key; every other field, `env`, `args` and `deploy` included, is replaced whole. `null` clears `label`, `port`, `onDemand`, `bootstrap`, `deploy`, `dump` and `load`, and keys inside those three groups. The change is saved and never restarts a running server: `GET` the server, and restart it when `restartRequired` is `true`. Query: `dryRun`, `ifPreview`. | `config` | ✅ |
| `DELETE /api/servers/:id` | Stop and remove a server. The entry is removed only once its process is stopped; a stop that fails answers `409` with the lifecycle result, and the entry stays. | `config` | ✅ |
| `POST /api/servers/orphans/:id/stop` | Stop an orphaned process this panel started. | `lifecycle` | ✅ |
| `POST /api/servers/start-all` | Start every enabled server in a workspace. | `lifecycle` | ✅ |
| `POST /api/servers/stop-all` | Stop every server in a workspace, persistent entries included if asked. Query: `withPersistent`. | `lifecycle` | ✅ |
| `GET /api/servers/:id/usage` | Recorded CPU and memory, with the restarts and crashes in the same window. `hours` is 1 to 168 (default 24). Readings are kept for 7 days in 5-minute buckets; a longer window merges buckets to about 400 points, and `bucketMs` says how wide each is. A span with no reading has no point, and a member that was never measured is absent. `events` are this server's `start`, `exit`, `crash`, `forced-restart` and `deploy` history events, the newest 400. Query: `hours`. | `read` | ✅ |
| `GET /api/servers/:id/logs` | Buffered log lines from memory. `limit` is 1 to 100000. Query: `limit`. | `logs` | ✅ |
| `GET /api/servers/:id/stream` | Server state and logs as server-sent events. Every frame carries an `id:` sequence. Reconnect with `Last-Event-ID` (or `?since=<seq>`) to replay buffered `log` frames after one current `server` snapshot. Query: `since`. | `read` | ✅ |
| `POST /api/servers/:id/start` | Start a server. | `lifecycle` | ✅ |
| `POST /api/servers/:id/stop` | Stop a server. | `lifecycle` | ✅ |
| `POST /api/servers/:id/restart` | Restart a server. Answers once the restart began; read the server for its `status` and `health`. | `lifecycle` | ✅ |
| `POST /api/servers/:id/clear-logs` | Forget the buffered log lines. | `lifecycle` | ✅ |
| `POST /api/servers/:id/free-port` | Ask whatever holds this server's port to stop. A holder this panel supervises is refused. | `lifecycle` | ✅ |
| `POST /api/servers/:id/deploy` | Run the deploy steps, then restart (waits for the outcome by default). Waits for the steps, up to their own `timeoutMs`; `?wait=false` answers `202` instead, for a client with a shorter limit (Node's `fetch` gives up after 5 minutes). `ok: true` means the steps ran, and `restart` says what followed: `{ outcome: "started" \| "refused" \| "skipped", error?, startedAt? }`. Started is not healthy yet: read the server. With `deploy.undo` steps the answer also waits until the new process is up; if it is not, the undo steps run, it is restarted and the answer is `409 DEPLOY_UNHEALTHY`. Query: `wait`. | `lifecycle` | ✅ |
| `PUT /api/servers/:id/secrets` | Set or clear a server's secret environment values (write-only). The values go to the workspace secrets file (0600); nothing is echoed back. A name the entry's `secretEnv` does not declare is refused; `declare: true` adds it in the same step. The view reports `secretEnvSet` (names only). | `config` | ✅ |
| `POST /api/servers/:id/snooze` | Silence a server's alerts for a while. Trouble that still stands when the snooze ends is told then. Set pauseRecovery to also defer crash retries and health restarts. Asking again replaces both settings. | `lifecycle` | ✅ |
| `DELETE /api/servers/:id/snooze` | Let a server's alerts through again. | `lifecycle` | ✅ |
| `PUT /api/servers/:id/deploy-hook` | Set up a push webhook that deploys this server, or replace its secret. Paste `path`, behind an address the Git host can reach, and `secret` into the repository's webhook settings. The secret is in this answer only; asking again replaces it, and the old one stops working. | `config` | ✅ |
| `DELETE /api/servers/:id/deploy-hook` | End this server's push webhook. | `config` | ✅ |

### jobs

Commands run on demand or on a schedule — their own file, store and runs.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `GET /api/jobs` | Every job in a workspace, with what each is doing. A broken entry is listed with a `problem` and does not run; the others still do. `fileError` is set when the file as a whole cannot be read. | `read` | ✅ |
| `POST /api/jobs` | Declare a job. | `config` | ✅ |
| `GET /api/jobs/:id` | One job, with what it is doing. | `read` | ✅ |
| `PATCH /api/jobs/:id` | Edit a job. Only the keys sent change; `null` clears `label` or `description`. A new schedule, or enabling a job, waits for the next occurrence — it never runs a past one. | `config` | ✅ |
| `DELETE /api/jobs/:id` | Remove a job, with its run history, log and stored secrets. A run in flight is stopped first. | `config` | ✅ |
| `POST /api/jobs/:id/run` | Start a run now. Answers `202` with the `runId` as soon as the run starts; follow it in the state frame or `GET /api/jobs/:id/runs/:runId`. `?wait=true` holds the request until the run ends (`200` with `run`), for at most 30 s, then answers `202`. A run already in flight is `409 JOB_RUNNING`, never queued. A failed run is a `200`: its `outcome` is the answer. Query: `wait`. | `lifecycle` | ✅ |
| `POST /api/jobs/:id/stop` | Stop the run in flight. Waits for the run to end. `stopped: false` means nothing was running. | `lifecycle` | ✅ |
| `GET /api/jobs/:id/runs` | A job's recent runs, newest first. | `read` | ✅ |
| `GET /api/jobs/:id/runs/:runId` | One run and the lines it wrote. | `read` | ✅ |
| `PUT /api/jobs/:id/secrets` | Set or clear a job's secret environment values (write-only). As for a server, `declare: true` included. | `config` | ✅ |
| `GET /api/jobs/:id/log` | A job's own log lines, with search, a stream filter and cursors. Pages like `GET /api/logs/:id`: pass a line's `cursor` back as `?after=` or `?before=`. Query: `after`, `before`, `search`, `since`, `stream`, `tail`. | `logs` | ✅ |

### logs

Live and persisted logs.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `GET /api/logs` | Every server in one workspace with its on-disk log files. | `logs` | ✅ |
| `GET /api/log-search` | Search every server's and job's log at once. The newest matching lines, oldest first, each with its workspace, kind and id. Without `workspace`, every workspace the caller may read. `search` ignores case; `limit` is 1 to 1000 (100). It reads the last 5000 lines of each log. Query: `limit`, `search`, `since`, `stream`. | `logs` | ✅ |
| `GET /api/logs/:id` | Persisted log lines, with search, a stream filter and cursors. `tail` is 50 to 5000; `stream` is `stdout`, `stderr` or `system`. A cursor older than the lines it can read is `400 CURSOR_OUT_OF_RANGE`. Each line carries a `cursor`; pass it back as `?after=` (oldest first) or `?before=` (newest last) to page without repeating or skipping a line: both are exclusive, a cursor is `<ts>:<n>` (the `n`th line of millisecond `ts`), and a bare `<ts>` stands for that whole millisecond. These are log positions, not the `?since=<seq>` of the event streams; `?since=` here is the older name for `?after=`. Query: `after`, `before`, `search`, `since`, `stream`, `tail`. | `logs` | ✅ |
| `DELETE /api/logs/:id` | Delete the persisted logs of one server. | `lifecycle` | ✅ |
| `GET /api/logs/:id/download` | Download one rotated log file. `file` names one rotation (`404 UNKNOWN_LOG_FILE` otherwise). Query: `file`. | `logs` | ✅ |

### mcp

The Model Context Protocol server: the panel's tools for an AI client.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `POST /api/mcp` | Model Context Protocol (Streamable HTTP, JSON answers). One JSON-RPC message per POST; a notification is answered `202` with no body. Tools: servers, logs, lifecycle, jobs, undoing a config change, proxy routes, backups. `tools/list` shows only what the credential's scopes allow; every call runs the matching `/api` route as the caller. Serves protocol 2026-07-28 (`server/discover`) and 2024-11-05 to 2025-11-25 (`initialize`). | `logs` |  |
| `GET /api/mcp` | Not offered: the MCP server opens no stream. | `read` |  |
| `DELETE /api/mcp` | Not offered: the MCP server keeps no session. | `read` |  |

### workspaces

The ownership boundary: one scope per setup.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `GET /api/config-history` | What changed in one workspace's servers, jobs and settings, newest first. The last 200 changes, hand edits made while the panel runs included. `changedSince` names what was edited again, which an undo would discard. | `config` | ✅ |
| `POST /api/config-history/:id/undo` | Undo one change to a workspace's servers, jobs or settings. Takes back only what that change set; later changes to anything else stay. It runs the matching routes as you, so their scopes and refusals apply. Undoing an added server stops and removes it; secret values are never kept, so a brought-back entry needs them set again, and it goes to the end of the list. The undo is a change of its own, which can be undone. | `config` | ✅ |
| `GET /api/workspaces` | Every workspace, with its live state. An account with a `workspaces` limit gets only its own. | `read` |  |
| `POST /api/workspaces` | Create a workspace. | `config` |  |
| `PATCH /api/workspaces/:id` | Rename a workspace. | `config` |  |
| `DELETE /api/workspaces/:id` | Stop and remove a workspace. | `config` |  |

### backups

Archives of config, secrets, TLS and data paths.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `PUT /api/settings/backup-password` | Store the password automatic backups are encrypted with (write-only). `backups.schedulePasswordSet` in the settings says whether one is stored. | `config` |  |
| `DELETE /api/settings/backup-password` | Forget the password automatic backups are encrypted with. | `config` |  |
| `GET /api/backups` | Archives on disk, and the paths a backup would capture. The selection model of a backup dialog: fetch it when one opens. It is not in the state frame. | `read` |  |
| `POST /api/backups` | Create a backup (optionally password-protected). | `config` |  |
| `GET /api/backups/:name/download` | Download one archive. | `config` |  |
| `DELETE /api/backups/:name` | Delete one archive. | `config` |  |
| `POST /api/backups/:name/copy` | Send one archive off the machine again, in the background. | `config` |  |
| `POST /api/backups/:name/test` | Restore one archive into a temporary folder and say what would not come back. Changes nothing. Answers once the whole archive was read, and needs free space for what it unpacks to. `ok` is false when something in the archive cannot be restored; `missing` lists what this machine has now and the archive does not. | `config` |  |
| `POST /api/backups/restore` | Plan or apply a restore from a stored or uploaded archive. Only plans, and changes nothing, unless `?confirm=true`. Query: `confirm`. | `config` |  |

### auth

Sessions and the panel accounts.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `GET /api/auth/session` | Who this request is, and how the panel is protected. | — |  |
| `POST /api/auth/login` | Exchange an account id and secret for a session cookie. An account with two-step sign-in answers `SECOND_STEP_REQUIRED` until `code` comes with them: the code its app shows, or a recovery code. | — |  |
| `POST /api/auth/logout` | Drop the session cookie. | — |  |
| `POST /api/auth/accounts` | Create an account (signed-in session required). The secret is returned **once**; only a hash is stored. Omit `secret` to have the panel generate one. | `admin` |  |
| `GET /api/auth/accounts` | Every account, without its secret (signed-in session required). `servers` absent is every server and `[]` is none. `scopes` lists every scope and whether a workspace limit narrows it. | `admin` |  |
| `PATCH /api/auth/accounts/:id` | Change an account's label, scopes, limits, enabled flag or temporary access (session required). `temporary` adds scopes for up to 7 days: `{ scopes, minutes }`. It replaces a grant still running, and `null` ends it. `null` for `workspaces` or `servers` lifts that limit, and `servers: []` allows none. An account that holds `admin` only this way cannot manage accounts, switch authentication off or install a UI. Refused when it would lock the panel: disabling the account that is asking (`CANNOT_REVOKE_SELF`) or the last one that can sign in (`LAST_ACCOUNT`), or leaving no enabled account with `admin` (`LAST_ADMIN`). | `admin` |  |
| `DELETE /api/auth/accounts/:id` | Revoke an account, and end its sessions (signed-in session required). Refused for the account that is asking (`CANNOT_REVOKE_SELF`), the last account that can sign in (`LAST_ACCOUNT`), and the last enabled account with `admin` (`LAST_ADMIN`) — each would lock the panel. | `admin` |  |
| `POST /api/auth/accounts/me/secret` | Set a new secret for the signed-in account (signed-in session required). Needs the current one: `{ currentSecret, newSecret }`. Keeps the session that made the change and ends the account's others. | `read` |  |
| `POST /api/auth/accounts/me/two-step` | Start two-step sign-in for the signed-in account (signed-in session required). Answers a new secret for an authenticator app. Nothing is on until `…/two-step/confirm` gets a code made with it, within 10 minutes. | `read` |  |
| `DELETE /api/auth/accounts/me/two-step` | Switch two-step sign-in off for the signed-in account (signed-in session required). Needs the secret and a code, or a recovery code. With both lost, the command `account edit <id> --no-two-step` on the machine does it. | `read` |  |
| `POST /api/auth/accounts/me/two-step/confirm` | Switch two-step sign-in on with a first code (signed-in session required). Answers ten recovery codes, **once**. The account's other sessions end, and its secret no longer works as a bearer credential. | `read` |  |
| `DELETE /api/auth/password` | Turn authentication off (signed-in session required). The accounts stay on disk — this switches the guard off, so the next start is unarmed until an account signs in again. | `admin` |  |

### notifications

Telegram delivery and webhook destinations.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `PUT /api/notifications/destinations/:id/token` | Store a Telegram destination's bot token (verified first). | `config` | ✅ |
| `DELETE /api/notifications/destinations/:id/token` | Forget a Telegram destination's bot token. | `config` | ✅ |
| `POST /api/notifications/destinations/:id/test` | Send a test message to one destination. | `config` | ✅ |
| `POST /api/notifications/test-webhook` | Send a test to one webhook destination. | `config` | ✅ |
| `POST /api/notifications/destinations/:id/detect-chats` | List the chats a Telegram destination's bot can see. | `config` | ✅ |

### ddns

Dynamic DNS accounts and hostnames.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `GET /api/ddns` | Dynamic DNS policy, live state and the providers this build knows. | `read` | ✅ |
| `PUT /api/ddns` | Replace the dynamic DNS block. Pass `?ifConfig=` with the first 32 hex digits of SHA-256 of the compact JSON config from GET /api/ddns to refuse a changed configuration (409 DDNS_CHANGED). Query: `ifConfig`. | `config` | ✅ |
| `PUT /api/ddns/credentials/:id` | Store the credentials of one DDNS account. Pass `?ifConfig=` with the first 32 hex digits of SHA-256 of the compact JSON config from GET /api/ddns to refuse a changed configuration (409 DDNS_CHANGED). Query: `ifConfig`. | `config` | ✅ |
| `DELETE /api/ddns/credentials/:id` | Forget the credentials of one DDNS account. Pass `?ifConfig=` with the first 32 hex digits of SHA-256 of the compact JSON config from GET /api/ddns to refuse a changed configuration (409 DDNS_CHANGED). Query: `ifConfig`. | `config` | ✅ |
| `POST /api/ddns/check` | Run a dynamic DNS pass now. Pass `?ifConfig=` with the first 32 hex digits of SHA-256 of the compact JSON config from GET /api/ddns to refuse a changed configuration (409 DDNS_CHANGED). Query: `ifConfig`. | `config` | ✅ |

### proxy

The reverse proxy: engine, routes and certificates.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `GET /_gate/check` | Whether this visitor may open a guarded route (the proxy engine only). | — |  |
| `GET /_gate/wake` | Start the sleeping server a visitor asked for (the proxy engine only). | — |  |
| `POST /_gate/sign-in` | Sign a visitor in to a guarded hostname (the proxy engine only). | — |  |
| `GET /_gate/sign-out` | Sign a visitor out of a guarded hostname (the proxy engine only). | — |  |
| `GET /api/proxy` | Reverse proxy policy, engine and resolved routes. An account with a `workspaces` limit sees only its own workspaces' routes and DNS accounts. | `read` |  |
| `PATCH /api/proxy` | Change the reverse proxy settings or its route table. A `200` means saved. Applying it to the engine follows; an engine that does not apply it is named in the answer's `applyError` (and `status.lastError`), and the saved settings stay. A workspace-limited account replaces only the routes of its workspaces, in their places; it may send back a route naming no workspace only unchanged. `routes` replaces the table, so to change one route without losing another client's, pass `?ifRoutes=`: the first 32 hex digits of the SHA-256 of `config.routes` as you read it, as compact JSON. When the table has changed since, nothing is saved (`409 ROUTES_CHANGED`). A route sent without `access` keeps the stored one; `null` opens it. Query: `ifRoutes`. | `proxy` |  |
| `POST /api/proxy/engine` | Install or update the proxy engine. An engine that installed but did not apply the configuration answers `200` with `applyError`. | `proxy` |  |
| `POST /api/proxy/start` | Start the proxy engine. | `proxy` |  |
| `POST /api/proxy/stop` | Stop the proxy engine. | `proxy` |  |
| `POST /api/proxy/routes` | Add one proxy route. Leaves every other route alone, so no `ifRoutes` is needed. A `target: "server"` route without a `workspace` takes the default one. | `proxy` |  |
| `PATCH /api/proxy/routes/:id` | Change one proxy route. Only the fields sent change. A new `target` clears the fields of the old one, and a route that points somewhere else verifies its upstream certificate again unless `upstreamSkipVerify` is sent. | `proxy` |  |
| `DELETE /api/proxy/routes/:id` | Remove one proxy route. | `proxy` |  |
| `POST /api/proxy/routes/:id/retry-certificate` | Make the engine ask the CA again for one route. | `proxy` |  |
| `POST /api/proxy/apply` | Regenerate and reload the engine configuration. | `proxy` |  |
| `POST /api/proxy/revert` | Go back to the engine configuration that applied before the last one. | `proxy` |  |
| `PUT /api/proxy/certificates/:id` | Store a certificate pair that routes with `tls: "manual"` serve. | `proxy` |  |
| `DELETE /api/proxy/certificates/:id` | Remove an uploaded certificate pair. | `proxy` |  |

### tls

The panel certificate.

| Endpoint | What it does | Scope | |
| --- | --- | --- | --- |
| `POST /api/settings/tls` | Upload the certificate and key the panel should serve. | `admin` |  |
| `DELETE /api/settings/tls` | Remove the certificate pair. | `admin` |  |

## Error codes

`GET /api/meta` serves the same list as `errorCodes`.

| `code` | status | meaning |
| --- | --- | --- |
| `INVALID_INPUT` | 400 | the body, query or path did not validate; `detail` lists the fields |
| `ID_MISMATCH` | 400 | a `PUT` body's `id` does not match the path id |
| `NOT_FOUND` | 404 | no route matches this method and path |
| `PAYLOAD_TOO_LARGE` | 413 | the request body was larger than the panel accepts (1 MB, or the route's own ceiling for an upload) |
| `LENGTH_REQUIRED` | 411 | the request body was chunked, so its size could not be checked before reading it — send a `Content-Length` |
| `INTERNAL_ERROR` | 500 | a failure with no more specific code; the panel logged it |
| `DETAILED_ERROR` | 500 | a `DetailedError` thrown without a code — a bug in the panel |
| `HTTP_EXCEPTION` | 500 | a refusal from the HTTP framework itself (an unsupported media type, say); the status line carries its real status |
| `AUTH_REQUIRED` | 401 | no valid session or token; show the login screen |
| `AUTH_UNARMED` | 401 | authentication is on but no password is set, and the caller is not this machine |
| `AUTH_DISABLED_REMOTE` | 401 | authentication is off and the caller is not this machine (a proxy counts) |
| `LOGIN_FAILED` | 401 | a sign-in failed: wrong id or secret (401), or no account can sign in yet (409) |
| `SECOND_STEP_REQUIRED` | 401 | the id and secret were right, and this account also needs a code: sign in again with `code` |
| `PROGRAM_ACCOUNT` | 409 | the shared account for agents cannot have two-step sign-in: its secret has to work alone |
| `TWO_STEP_ON` | 409 | two-step sign-in is on for this account already |
| `SECOND_STEP_WRONG` | 401 | the code is wrong, was used before or has expired |
| `LOGIN_THROTTLED` | 429 | too many failed sign-ins; wait for `Retry-After` (also `detail.retryAfterMs`) — this used to be `LOGIN_FAILED` with a 429 |
| `SESSION_REQUIRED` | 403 | this operation needs a signed-in session, not a bearer credential (this machine passes while authentication is off or has no account) |
| `TOKEN_SCOPE` | 403 | the account's scopes do not cover this route, or its workspace or server limit excludes it; `detail` names what it needed and what it holds |
| `CURRENT_PASSWORD_WRONG` | 401 | `currentSecret` was incorrect (the code keeps its older name) |
| `EXPOSED_WITHOUT_PASSWORD` | 400 | this would expose the panel with authentication off or no password |
| `EXPOSURE_BLOCKED` | 400 | the listener change would expose the panel without auth and a custom secret |
| `PROXY_EXPOSURE_BLOCKED` | 400 | a proxy route to the panel would expose it without auth and a custom secret |
| `CROSS_ORIGIN` | 403 | a cookie-authenticated write from another origin |
| `HOST_NOT_ALLOWED` | 421 | the `Host` header names a host this panel does not answer to |
| `INVALID_TOKEN` | 403 | the local `/_hh` token does not match `run.json` |
| `METHOD_NOT_ALLOWED` | 405 | `/api/mcp` answers POST only: it opens no stream and keeps no session |
| `NOT_LOOPBACK` | 403 | this local-only operation was called from another machine |
| `INVALID_SETTINGS` | 400 | the settings patch was rejected by the store |
| `CONFIG_CHANGED_ON_DISK` | 409 | the config file was edited since the panel read it; it reloads, so retry |
| `UNKNOWN_CHANGE` | 404 | no config change has that id; only the last 200 of each history are kept |
| `STALE_PREVIEW` | 409 | the edit or target differs from the preview. Preview again before confirming |
| `CHANGED_SINCE` | 409 | the setting an undo would put back changed again since; `detail.paths` names it |
| `NOTHING_TO_UNDO` | 409 | the change set nothing the panel uses: the order of entries, an unknown key, or a value that is the default anyway |
| `ROUTES_CHANGED` | 409 | the proxy's routes are no longer the ones `?ifRoutes=` names; read them again |
| `UNKNOWN_WORKSPACE` | 404 | `?workspace=` names no workspace this panel has |
| `SERVER_EXISTS` | 409 | a server with this id already exists in the workspace |
| `INVALID_SERVER` | 400 | the store refused the entry as written; the message names the field |
| `WORKSPACE_EXISTS` | 409 | a workspace with that id already exists |
| `INVALID_WORKSPACE` | 400 | the workspace registry refused the change (a bad id or label, or removing the only workspace) |
| `BODY_INCOMPLETE` | 400 | the connection ended before the whole request body arrived; send it again |
| `HOOK_REFUSED` | 401 | a push webhook's signature is wrong, or the server has no webhook. Paste the secret again, or replace it |
| `NO_DEPLOY` | 400 | this server has no deploy steps — nothing to run. Add a `deploy` block to its entry |
| `DEPLOY_RUNNING` | 409 | a deploy is already running for this server; wait for it, or stop the server to cancel it |
| `DEPLOY_UNHEALTHY` | 409 | the deploy steps succeeded but the restarted server did not come up, so its `deploy.undo` steps ran; the message says how that went |
| `DEPLOY_FAILED` | 409 | a deploy step failed — the previous process is still running; `detail` describes the step |
| `ACCOUNT_EXISTS` | 409 | an account with that id already exists — ids are what a login is keyed on, so two cannot share one |
| `UNKNOWN_JOB` | 404 | no job has that id in this workspace |
| `JOB_EXISTS` | 409 | a job with that id already exists — the id names its log and its history, so two would interleave output that cannot be untangled |
| `UNKNOWN_JOB_RUN` | 404 | that job has no run with this id — only its last 50 runs are kept |
| `NO_RETAINED_FAILURE` | 404 | that job has no retained failed, timed-out or spawn-error run in its history |
| `JOB_RUNNING` | 409 | that job is already running; a second copy is refused rather than queued behind the first |
| `INVALID_JOB` | 400 | the job would not be runnable — the message names the field and the fix (usually a cron expression that does not parse) |
| `INVALID_CONFIG` | 400 | the jobs file could not be read, or is not a jobs file — it was left untouched so a hand-edit is not lost |
| `UNKNOWN_ACCOUNT` | 404 | no account has that id |
| `CANNOT_REVOKE_SELF` | 400 | that is the account making the request — sign in as another one to revoke it, or the caller signs itself out mid-action |
| `LAST_ACCOUNT` | 400 | that is the last account that can sign in; revoking it would leave the panel with no way in |
| `LAST_ADMIN` | 400 | that is the last enabled account with `admin`; taking it away would leave no one able to manage accounts from the panel |
| `UNKNOWN_SERVER` | 404 | no server has that id in the workspace |
| `SERVER_DISABLED` | 409 | the entry is switched off (`enabled: false`) |
| `SERVER_BUSY` | 409 | a stop, or the same action, is already in flight |
| `PORT_IN_USE` | 409 | the port asked for is held: an entry's that could not be freed, or a new one for the panel |
| `FREE_PORT_FAILED` | 409 | the entry's port could not be freed: nothing holds it, or the holder is supervised by this panel |
| `DEPENDENCY_FAILED` | 409 | an entry in `dependsOn` could not be started |
| `ACTION_FAILED` | 409 | a lifecycle refusal none of the more specific codes describes |
| `UNKNOWN_ORPHAN` | 404 | no orphaned process is running under that id |
| `ORPHAN_SURVIVED` | 409 | an orphaned process ignored the stop |
| `UNKNOWN_LOG_FILE` | 404 | that file is not one of this entry's log rotations |
| `CURSOR_OUT_OF_RANGE` | 400 | an `?after=`/`?before=` log cursor is older than the lines this route reads; download the log file for the full history |
| `INVALID_PROXY` | 400 | the proxy configuration failed validation; `detail` lists the problems |
| `PROXY_DISABLED` | 400 | the reverse proxy is switched off |
| `SERVER_ASLEEP` | 503 | the app behind this hostname was asleep and is starting; `Retry-After` says when to ask again |
| `PROXY_ROUTE_EXISTS` | 409 | a proxy route with that id exists already |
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
| `CONFIG_COPY_CONFLICT` | 400 | a directory could not be copied over a non-directory (this used to leak the Node code `ERR_FS_CP_DIR_TO_NON_DIR`) |
| `TELEGRAM_TOKEN_REJECTED` | 400 | Telegram did not accept the bot token |
| `TELEGRAM_LIST_FAILED` | 400 | listing chats from Telegram failed |
| `TELEGRAM_SEND_FAILED` | 400 | the test message could not be delivered through Telegram |
| `WEBHOOK_SEND_FAILED` | 400 | the test webhook could not be delivered |
| `UNKNOWN_DESTINATION` | 404 | no notification destination has that id in this workspace |
| `DDNS_CHANGED` | 409 | the workspace DDNS configuration changed since it was read |
| `INVALID_DDNS` | 400 | the DDNS configuration failed validation; `detail` lists the problems |
| `INVALID_DDNS_CREDENTIALS` | 400 | the DDNS account credentials were rejected by their provider |
| `UNKNOWN_DDNS_PROVIDER` | 400 | no DDNS provider has that id |
| `NOT_WSL` | 400 | the temperature bridge is WSL2-only |
| `WINDOWS_DRIVE_MISSING` | 400 | the Windows drive is not mounted where the helper must be written |
| `SCRIPT_WRITE_FAILED` | 400 | the temperature helper could not be written |
| `LIBRARY_INSTALL_FAILED` | 400 | LibreHardwareMonitor could not be installed |
