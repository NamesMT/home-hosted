# The API

Everything the panel does goes through one HTTP API, at the address the panel listens on (`http://127.0.0.1:3999` by
default).

| To | Read |
| --- | --- |
| find a route, its scope, an error code | [API reference](./API_REFERENCE.md) |
| see a body's fields | `GET /openapi/spec.json` (OpenAPI 3, no credential needed), browsable at `/openapi/ui` |
| list only paths and methods | `GET /openapi/index.json`, for example `{ "/api/state": ["GET"] }` |
| add or change a server | [Changing a server](#changing-a-server) |
| follow what happens | [Live events](#live-events) |
| call it from TypeScript | [The TypeScript client](#the-typescript-client) |
| connect an AI agent | [For an AI agent](#for-an-ai-agent) |

`/api/openapi/{spec.json,index.json,ui}` answer `308` to the `/openapi` documents.

## Authenticating

| Client | Credential |
| --- | --- |
| A browser UI served by the panel | the `hh_session` cookie from `POST /api/auth/login` with `{ id, secret }`, plus `code` when that answers `401 SECOND_STEP_REQUIRED` |
| Anything else | `Authorization: Bearer <id>:<secret>`. An account with [two-step sign-in](./SECURITY.md#accounts-sessions-and-lockout) is refused |

```bash
home-hosted account create monitor --scope read   # prints the secret once
curl -H "Authorization: Bearer monitor:hh_…" http://127.0.0.1:3999/api/state
```

- `401 AUTH_REQUIRED` means "show your login screen". A session ends when idle; a secret works until it is changed.
- **With no account in force** (authentication off, or on with none set), `/api` answers only a direct request from this
  machine, or a credential. Anything else, proxied requests included, is `401 AUTH_DISABLED_REMOTE` or `401 AUTH_UNARMED`.
- **A bearer credential is refused** (`403 SESSION_REQUIRED`) for managing accounts, switching authentication off, installing a
  UI and restoring the panel's credentials. These need a signed-in session with `admin`.
- `POST /api/auth/logout` needs no credential.

> [!WARNING]
> **`admin` and `config` run any command as the panel's user.** Give a script only the
> [scopes](./SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something) it needs.

## Workspaces and queries

- Workspace routes take `?workspace=<id>`; without it they use the default workspace. An unknown id is
  `404 UNKNOWN_WORKSPACE`.
- **A server id is unique only inside its workspace**: key what you store by `(workspaceId, serverId)`.
- **An undeclared query key is a `400 INVALID_INPUT`** that names it, cache-busters included.
- A flag is `0`, `1`, `true` or `false`. A number outside a route's range is refused, not clamped.

## Changing a server

```bash
curl -X PATCH "http://127.0.0.1:3999/api/servers/web?workspace=default" \
  -H 'content-type: application/json' -H "Authorization: Bearer $HH_TOKEN" -d '{"port":4001}'
curl -H "Authorization: Bearer $HH_TOKEN" "http://127.0.0.1:3999/api/servers/web?workspace=default"   # restartRequired?
curl -X POST -H "Authorization: Bearer $HH_TOKEN" "http://127.0.0.1:3999/api/servers/web/restart?workspace=default"
```

For a guarded edit, pass the [CLI dry run](./CLI.md#for-scripts)'s `previewId` as
`?workspace=default&ifPreview=<previewId>` with the same patch. On `409 STALE_PREVIEW`,
review the current configuration and obtain approval for a fresh preview before retrying.

- **Send only the fields to change.** `restart`, `health` and `stop` merge key by key; every other field is replaced whole,
  `env` and `args` included. `null` clears `label`, `port`, `onDemand`, `bootstrap`, `deploy`, `dump` and `load`, and keys inside
  those three groups; for another field send the value you want.
- Check `GET /api/servers` for `fileError` before treating a missing entry as absent. A configuration error can leave last-known rows in the list.
- `GET /api/servers/:id` includes `dependencies` beside `server` when startup dependencies are configured.
  It lists direct and transitive services in startup order, followed by any missing IDs. Rows contain
  state only. Health is included only for running dependencies.
- **A change never restarts a running server.** `GET /api/servers/:id` says `restartRequired: true` when the process still runs
  with older settings. [Which fields need a restart](./SERVERS.md#changing-a-server).
- `POST /api/servers` takes `id`, `command` and the fields you choose; the workspace's defaults fill the rest, so leave out
  what you did not choose. It does not start the server: `POST /api/servers/:id/start` does.
- The answer is `{ server, warnings? }`, the stored entry.
- Fields: [SERVERS.md](./SERVERS.md#field-reference).

## Errors

Every failure is one JSON envelope with a stable `code`:

```json
{ "message": "unknown server \"web\"", "code": "UNKNOWN_SERVER", "detail": {} }
```

`detail` is there only when there is something to report, such as validation issues. Every code:
[API reference](./API_REFERENCE.md#error-codes).

| Status | Meaning |
| --- | --- |
| `400` | bad input |
| `401` | no valid credential |
| `403` | not allowed for this credential or origin |
| `404` | unknown id or route |
| `409` | the entry cannot do that now. `CONFIG_CHANGED_ON_DISK`: the config file was edited; retry |
| `413` | too large |
| `421` | [unknown host](./SECURITY.md#how-a-request-is-trusted) |
| `502` | the reverse-proxy engine or its download failed |

- A refused `start`, `stop` or `restart` also carries `ok: false` and `error`. Its `code` is `UNKNOWN_SERVER`,
  `SERVER_DISABLED`, `SERVER_BUSY`, `PORT_IN_USE`, `DEPENDENCY_FAILED` or `ACTION_FAILED`. A dependency that is up but
  unhealthy does not refuse the start.
- An unknown route under `/api` is `404 NOT_FOUND` with `detail.routes`. Without a credential it is `401 AUTH_REQUIRED`.

### A failed deploy step

`POST /api/servers/:id/deploy` answers `409 DEPLOY_FAILED` when a step fails, with `detail`:

```json
{ "step": 2, "steps": 3, "command": "pnpm build", "exitCode": 1, "output": ["src/a.ts: error", "build failed"] }
```

- `exitCode` is absent when the step was killed or did not start; `timedOut` is `true` when it ran out of time.
- `output` is the step's last lines, [bounded and masked](./SERVERS.md#when-a-step-fails), oldest first. Treat it as untrusted
  text that may still hold a secret.
- `detail` is absent when the deploy was stopped, and from an older panel.

## Endpoints

All of them, with their scopes: [API reference](./API_REFERENCE.md#endpoints).

While an entry is `crashed` or in `backoff`, its view's `lastStderr` has the last lines the failed run wrote to stderr, beside
`lastError`.

## What this panel is

`GET /api/meta` describes the panel and your credential. You do not need it before other calls.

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

- **`version`** is the release; **`apiVersion`** the response-shape version.
- **`credential.kind`** is `session`, `token` (`name` is the account's label) or `local` (this machine, with no account in
  force). `actor` is how history names it.
- **`refused`** lists the actions this credential may not take. It does not list scopes.
- **`features`** says which optional parts are on **now**; do not cache it across a settings save.
- **`errorCodes`** is every code; **`events`** every stream event name.

Send **`x-home-hosted-client: <name>`** to label your calls in history and the
[audit log](SECURITY.md#who-changed-what). `GET /api/auth/session` carries the same `credential`.

## Live events

`GET /api/events` is a server-sent event stream. Browsers use `EventSource`; anything else a streaming `fetch` with the bearer
header. Every frame except `ping` is a JSON object whose `type` repeats the event name.

| `event:` | `data:` |
| --- | --- |
| `hello` | `{ type: "hello", ts, state }`: always first, the complete snapshot |
| `state` | `{ type: "state", ts, state }`: something changed |
| `server` | `{ type: "server", ts, workspaceId, serverId, server }`: one entry |
| `log` | `{ type: "log", ts, workspaceId, serverId, lines }`: new output |
| `ping` | the current time in ms (a bare number, not JSON), every 15 s |

- **Query:** `?workspace=<id>` narrows `server` and `log` frames to a workspace, `&serverId=<id>` to one server, and `?logs=0`
  drops log frames. An unknown workspace or server is a `404`; one outside the credential's limit is `403 TOKEN_SCOPE`.
- **Snapshots are complete; logs are best effort.** For a slow client, older `state` and `server` frames are replaced and log
  frames are dropped.
- The panel ends a stream when its credential stops being valid. A stream does not keep an idle session alive.
- `state.settingsError` is `{ message, path }` while `settings.json` cannot be applied, else `null`. A workspace's own problem is
  its `configError`.
- `state.update`, with the update check on, is `{ available, latest, releaseUrl, checkedAt, error, notes, notesOmitted }`.
  **Render `notes` as plain text**: it comes from the npm registry.

### Resuming a stream

Every frame has an `id:`. Send the last one back as the `Last-Event-ID` header (an `EventSource` does) or `?since=<seq>`, which
wins. A `Last-Event-ID` that is not a number starts a fresh stream.

A resumed stream sends **one current snapshot** (`hello`, or `server` on a per-server stream), then the `log` frames you missed,
oldest first:

- Apply the snapshot as state, and the replay to your log buffer only. You need not refetch `/api/state`.
- Only the last 200 `log` frames (at most 256 KB) are kept. `/api/logs/:id?after=` and `/api/logs/:id/download` have the rest.

A fresh per-server stream (`GET /api/servers/:id/stream`) starts with the entry's last 200 lines; a resumed one does not.

## Metrics

`GET /api/metrics` is Prometheus text, with the same credential. Every series is a gauge. **A series with no reading is absent,
never `0`.**

- `hh_host_cpu_used_percent` (0–100) is the CPU figure to alert on; `hh_host_load1_per_cpu` is runnable tasks per core.
- `hh_server_restarts` is the current crash streak: compare it directly, not through `rate()`.
- `hh_server_uptime_ratio_24h` covers the time the panel observed the server.
- The state frame names what the platform cannot measure in `host.unmeasured`.

## Compatibility

- Responses and frames only gain fields: ignore what you do not know. Event names do not change.
- An undeclared key in a request body is a `400`.
- `apiVersion` changes only for a change an older client cannot read.

## The TypeScript client

`home-hosted/client` ships in the package, typed from the panel's routes. Use the one from the panel's release.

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

- `hh.json(...)` returns the body or throws a `HomeHostedError` (`status`, `code`, `detail`; a failed deploy's `detail` is a
  `DeployFailure`).
- `hh.api` is the Hono client rooted at `/api`; `hh.rpc` is rooted at `/`. Pass `fetch` to use your own.
- With a `token`, plain `http` to another machine is refused. Use https, or `allowInsecureToken: true` on a network you trust.
- `AppState`, `ServerView`, `SseMessage` and other types are exported.

## Generating a client in another language

```bash
pnpm dlx openapi-typescript http://127.0.0.1:3999/openapi/spec.json -o src/home-hosted.d.ts
```

Any OpenAPI generator works.

## For an AI agent

On this machine, install the skill with [`home-hosted skills`](./CLI.md#skills) or run [`home-hosted mcp`](./CLI.md#mcp). From
elsewhere, give the agent a scoped account and one of:

- the HTTP MCP server below;
- `/openapi/spec.json` and [SERVERS.md](./SERVERS.md).

### MCP

`POST /api/mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server (Streamable HTTP) with the
[same tools](./CLI.md#mcp) as `home-hosted mcp`.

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

- **The credential decides.** `tools/list` offers only what its scopes permit, and each call runs the matching `/api` route with
  its workspace and server limits.
- A tool's failure is a result with `isError: true` and the API's message and code.
- One JSON-RPC message per POST, answered with `application/json`; a notification is `202`. No stream and no session: `GET` and
  `DELETE` are `405`.
- **`2026-07-28`:** send `_meta["io.modelcontextprotocol/protocolVersion"]`; `server/discover` describes the server.
  `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name`, when sent, must match the body (`400`, `-32020`). An unsupported version is
  `400`, `-32022`.
- **`2024-11-05` to `2025-11-25`:** `initialize` negotiates the version, and `ping` answers.

## The local channel: `/_hh`

The CLI talks to the running panel here. **Use `/api` for anything else.** It takes only direct loopback requests
(`403 NOT_LOOPBACK`) with the token from `$HHOSTED_HOME/.hh/run.json` as `x-home-hosted-token` (`403 INVALID_TOKEN`). That token
is the panel's own key, with every scope: do not hand it out.

```bash
HH="$HOME/.home-hosted/.hh"
TOKEN=$(node -e "process.stdout.write(require('$HH/run.json').token)")
PORT=$(node -e "process.stdout.write(String(require('$HH/run.json').port))")
curl -sS -H "x-home-hosted-token: $TOKEN" "http://127.0.0.1:$PORT/_hh/usage"
```

- `/_hh/api/*` forwards to the matching `/api` route.
- For a persistent entry, `/_hh/usage` and a server's `resources` in the state have `application` and `nanny` beside the
  combined reading, each `{ rssBytes, processes, cpuPercent }`. They are absent for containers.
