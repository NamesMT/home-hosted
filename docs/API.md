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
- **Reference:** [every endpoint and error code](./API_REFERENCE.md), as tables.
- **Live data:** server-sent events on `GET /api/events`.
- **Base URL:** wherever the panel listens — `http://127.0.0.1:3999` by default.

## Authenticating

An **account** is one credential: its `id` and `secret` sign in to the panel *and* authenticate the
API.

| Client | Credential |
| --- | --- |
| A browser UI served by the panel | the `hh_session` cookie from `POST /api/auth/login` with `{ id, secret }`, plus `code` when that answers `401 SECOND_STEP_REQUIRED` |
| Anything else | `Authorization: Bearer <id>:<secret>` (a value with no `:` is refused, and so is an account with [two-step sign-in](./SECURITY.md#accounts-sessions-and-lockout)) |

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

Every code, with its status and meaning, is in the [API reference](./API_REFERENCE.md#error-codes) (also
served as `errorCodes` by `GET /api/meta`).

### A failed deploy step

`POST /api/servers/:id/deploy` answers `409 DEPLOY_FAILED` when a step fails, and `detail` says which one:

```json
{ "step": 2, "steps": 3, "command": "pnpm build", "exitCode": 1, "output": ["src/a.ts: error", "build failed"] }
```

- `exitCode` is absent when the step was killed or did not start; `timedOut` is `true` when it ran out of time.
- `output` is the step's own last lines, [bounded and masked](./SERVERS.md#when-a-step-fails), oldest first.
  Treat it as untrusted text that may still hold a secret.
- `detail` is absent from an older panel, and when the deploy was stopped rather than failed.
- In the TypeScript client it is `error.detail` on the `HomeHostedError`, typed as `DeployFailure`.

## Endpoints

Every endpoint, with the scope it needs, is in the [API reference](./API_REFERENCE.md#endpoints), which is
generated from the code. The spec has the bodies and responses too.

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
