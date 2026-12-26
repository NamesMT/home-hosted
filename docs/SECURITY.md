# Security

**Safe out of the box.** The panel listens on `127.0.0.1` only, behind an account, and refuses to
listen anywhere else — or to be served through its own reverse proxy — until you replace the first-run
secret with your own.

## The three things you actually have to do

1. **Set your own secret before exposing the panel.** The first `up` creates an account `default`
   with a generated secret and prints it; `home-hosted status` shows it again on the machine until you
   change it (Global settings → Authentication, or `home-hosted account secret default`). Then bind to `lan`
   — in the UI, the config, or `up --host lan`. Use a long, unique secret for network access.
2. **Treat an `admin` account as the user it runs as.** It can create and start server entries, which
   run any command as the panel's user. Give a script the least it needs (`--scope read`, or
   `read,lifecycle` for a deploy hook), and revoke it under Global settings → Authentication or with
   `home-hosted account revoke <id>`. `config` can run commands too — see
   [the scope table](#an-account-is-scoped-and-the-scopes-mean-something).
3. **Forgot the secret?** Run `home-hosted account reset` on the machine: it writes a fresh generated
   secret to the secrets file directly — no login needed — and prints it once (`HHOSTED_SECRET` sets
   your own instead). With no id it picks an `admin` account, and it enables one that was disabled. No
   credential can reset another's secret through the API; the machine is the way in.
   (`home-hosted account disable-auth` switches the guard off without deleting anything: only this
   machine reaches the panel until `home-hosted account enable-auth` switches it back on.)

## How a request is trusted

| Check | Rule |
| --- | --- |
| **Host** | must be an IP, `localhost`, a single-label or local-suffix name (`.local`, `.lan`, `.home.arpa`, …), a reverse-proxy route that serves the panel, or listed in `control.allowedHosts`. Otherwise `421`. This blocks DNS-rebinding attacks from web pages you visit. |
| **Origin** | a cookie-authenticated write from another origin is refused (`403 CROSS_ORIGIN`); cookies are `HttpOnly` and `SameSite=Strict`. Bearer requests are exempt — browsers never attach one on their own. |
| **Credential** | a session cookie (sign in with an account id **and** secret), or `Authorization: Bearer <id>:<secret>`. |
| **"This machine"** | a loopback request carrying **no** forwarding header (`Forwarded`, `X-Forwarded-For`, `X-Real-IP`, or the `X-Forwarded-Proto`/`-Host`/`-Port`/`-Prefix` family). Only such a request may use the local control channel, or use `/api` without a credential while no account is in force (anything else gets `401 AUTH_DISABLED_REMOTE` / `AUTH_UNARMED`). **This is a heuristic, not a guarantee:** a proxy that forwards a request while *stripping* every one of those headers looks like a local client. Do not put the panel behind a proxy configured to remove them. |

The CLI and local MCP bridge connect directly to the panel. Their local HTTP clients bypass
environment proxies so the `run.json` token stays on the local connection.

Reaching the panel through an **external** proxy or tunnel on a public name? Add the name to
`control.allowedHosts` in `.hh/settings.json` (or under Global settings → Listener, reached by IP).

## Accounts, sessions and lockout

An **account** is one credential: an `id` a person types (like a username) and a `secret` that opens
a browser session *and* works as `Authorization: Bearer <id>:<secret>` for a script.

- **The id is not secret; the secret is the credential.** A wrong id and a wrong secret answer
  identically and take the same time, so the login form does not confirm that an id exists.
- **Only a hash is stored**, and the secret is shown once — at creation, or when it is set.
- **Let the panel generate the secret for anything that makes API calls.** A secret you choose is
  stretched with scrypt, which costs tens of milliseconds on **every** bearer request; a generated one
  (`home-hosted account create <id>` without `HHOSTED_SECRET`) is checked with a fast hash. Keep a
  chosen secret for the human login.
- **Sessions** live in memory only, with an *idle* timeout that each request slides. Rotating an
  account's secret signs out that account's other sessions; any other change to it, revoking and
  disabling included, ends them all.
- **Global settings → Authentication → Accounts → Edit** changes an account's label, scopes and workspace limit
  (`PATCH /api/auth/accounts/{id}`); a refusal (such as the last admin dropping `admin`) shows beside
  the form.
- **"Last used"** is the latest sign-in or bearer request with that account, whichever came last.
- **Managing credentials over the API needs a session.** Creating, editing or revoking an account requires
  a signed-in session whose account holds `admin` (`403 SESSION_REQUIRED` / `TOKEN_SCOPE`); so do
  switching authentication off, installing a custom UI, and restoring an archive that carries
  `global:secrets`. A restore never writes the accounts or the panel's settings as a server's data either.
  This checks the route, not what a command running as the panel owner can do.
- **Three refusals keep the panel reachable**: you cannot revoke or disable the account you are signed
  in as (`CANNOT_REVOKE_SELF`), the last one that can sign in (`LAST_ACCOUNT`), or the last enabled
  `admin` (`LAST_ADMIN`).
- **Repeated login failures lock out per client address**, escalating to 15 minutes. The whole panel
  also accepts at most 100 failed sign-ins per 10 minutes, whatever address they claim; past that every
  sign-in — a correct one too — is `429` until the window closes. `home-hosted account reset` on the
  machine always works. A wrong bearer credential counts per client address too, and answers `401`.
- **Two-step sign-in** (Global settings → Authentication) makes one account also need a code from an
  authenticator app, so a stolen secret alone opens nothing:
  - Its secret is then refused as a **bearer credential**. Give scripts an account of their own.
  - Ten recovery codes, shown once, each replace the app one time. Using one sends a
    [panel access alert](./NOTIFICATIONS.md).
  - Five wrong codes pause the account's second step for a minute, twice as long each time up to an hour,
    from every address. That sends an alert too, because whoever guesses codes has the secret.
  - Lost both? `home-hosted account edit <id> --no-two-step` on the machine switches it off, and so does
    `account reset`. Like every CLI command it needs the machine's user, not a panel sign-in.
  - The app's key is stored readable in `.hh/.control-secrets.json` (mode 0600), as checking a code needs it,
    and is in every backup that includes the panel's secrets. Restoring one brings its two-step state back:
    off if it was off then, and used recovery codes work again.
  - The shared `agents` account cannot have it.
- **Upgrading removes no access.** An older release's password and API tokens become accounts on
  first read: the password becomes `default` with every scope, and each token an account with its own id
  and scopes (the single pre-0.14 token is `default` too, with every scope). A token whose id is taken
  becomes `default-token`; `home-hosted account ls` shows the ids.

## An account is scoped, and the scopes mean something

Seven scopes, **cumulative**, plus an optional `workspaces` and `servers` narrowing:

| scope | what it allows |
| --- | --- |
| `read` | state, configuration, logs, metrics and live feeds; not account administration or archive downloads |
| `logs` | server and job output, including the MCP tools `server_logs`, `search_logs` and `job_log`, without general `read` access |
| `lifecycle` | `read` plus start, stop, restart, deploy, free a port, clear logs and run or stop jobs |
| `config` | server, job, workspace and settings writes, and backups (only without a workspace limit). **This is command execution:** it writes what an entry or job runs, and the panel runs it |
| `proxy` | the reverse proxy: the engine, its routes and its certificates |
| `apps` | open the apps [a proxy route guards with a sign-in](./REVERSE_PROXY.md#who-may-open-an-app), and nothing in the panel; no other scope but `admin` includes it |
| `admin` | everything, including accounts, the audit log, the panel's TLS pair, switching authentication off, a UI install and restoring secrets |

Scopes apply to both sessions and bearer credentials. The local CLI uses its own channel, not an
account. A route with no declared requirement is refused.

**Access that ends by itself.** `home-hosted account grant agents --scope admin --for 1h` (or **Accounts →
Edit → Temporary access**) adds scopes for up to 7 days. The account then falls back to its own scopes,
and `--end` drops them early. An account that has `admin` only this way cannot manage accounts, switch
authentication off, install a UI or restore the panel's credentials. What it changed meanwhile stays: a
job or entry it added keeps running.

**What an agent should be given.** Start with `read` for diagnosis, or `logs` if it needs only output.
Both can expose sensitive information that applications print. `config` and `lifecycle` imply `read`.

With `lifecycle`, `--servers gateway` limits direct start, stop, restart and deploy requests to that id
in each allowed workspace. It blocks bulk starts and stops. Pair it with `--workspace` if the same id
exists elsewhere. This is **not** a process sandbox: the supervisor can start declared dependencies;
standalone free-port, clearing logs, stopping orphans and running or stopping jobs are not narrowed.
Do not add `config` to a restricted operator: configuration changes can stop or replace an entry.
Free-port can terminate unrelated processes or stop a Docker container. A combined MCP start checks the
grant **before** freeing a port.

> [!WARNING]
> **Scopes are not a boundary against someone holding the credential.** `admin` can do anything the
> panel's user can on this machine, and so can `config` inside its workspaces: `POST /api/jobs` with a
> `schedule` runs a command on its next occurrence, an entry with `autostart` runs at the next boot,
> and, without a workspace limit, `PATCH /api/settings` sets `host.tempCommand`, which the host monitor
> runs every sample. Give a monitor `read`, never `config`, and treat a leaked credential as that user
> until you revoke it.

**What `read` can see and do.** `GET /api/host/temperature` runs `host.tempCommand` to answer, so the
result is cached for a few seconds and concurrent callers share one probe. A monitor can also read the
**reverse-proxy table** (each public hostname and what it forwards to) and the **DDNS panel**
(provider, zone and account names) — never a credential value or a certificate key. Give a monitor an
account limited to the workspaces whose hostnames it may know.

**Workspace limits apply to workspace-scoped routes**, not to panel-wide settings, except the backup
policy and the temperature command, which a limited account cannot change.
On a scoped route, an account limited to `default` cannot act on `staging`. Leaving
`?workspace=` out means the default workspace and is checked as such;
`PATCH`/`DELETE /api/workspaces/:id` check the id in the path (creating a workspace and listing the
registry stay open); and panel-wide reads are narrowed:

| Surface | A limited account's copy holds |
| --- | --- |
| `GET /api/events` | its own workspaces' frames, and `hello`/`state` snapshots carrying only their subtrees (naming another workspace is `403 TOKEN_SCOPE`) |
| `GET /api/metrics` | only its own workspaces' series |
| `GET /api/state`, `GET /api/workspaces` | only the workspaces it names; of backups, whether they work but not the off-site command or any error text |
| `GET /api/settings` | the panel-wide settings, with backups cut down the same way |
| `GET /api/proxy` | its own routes and DNS accounts |
| `PATCH /api/proxy` | a route list is replaced whole, so a row naming another workspace is `403 TOKEN_SCOPE` and the rows it may not touch are carried over |

The proxy engine's own settings (`enabled`, ports, `dns01`, certificates) name no workspace, so a
limit does not reach them.

**Listing backups needs `read`; downloads and writes need `config`.** An archive carries every workspace's
secrets and the panel's own `.control-secrets.json` in the clear, so downloading one needs `config`
even though it is a `GET`. An archive spans every workspace, so every backup route answers a limited
account `403 TOKEN_SCOPE`.

**A server limit (`servers`) covers what a server prints, not only what may be done to it**, because a log can
hold a login token. An account limited to `web` starts, stops, restarts, deploys and snoozes `web`, and reads its
logs and usage history; every other server's are `403 TOKEN_SCOPE`, left out of `GET /api/logs` and
`GET /api/log-search`, and never sent on `GET /api/events`. No job's output is readable either. It still sees every
server's status, and **it does not narrow `config`**: whoever may change servers can add one that reads any file.

### What answers without an account

- `GET /healthz`: whether everything is up, and nothing else.
- `POST /_hook/deploy/<workspace>/<id>`: a [push webhook](./SERVERS.md#deploying-on-a-push), only for a server you
  set one up for. Each delivery must be signed with that server's own secret (HMAC-SHA256; GitLab sends the secret
  itself, so use https). It can start that server's declared deploy steps and nothing else. A captured delivery can
  be sent again, which deploys the same branch once more.

### Who changed what

`.hh/.logs/audit.ndjson` (0600, rotated at 5 MiB) has one line for each change asked for over the panel,
the API, the CLI and MCP, whether it worked or was refused. Global settings → Authentication shows the
newest, and `GET /api/audit` returns them to an `admin` account with no workspace limit.

- `account` is the account that signed in or sent the token. **It is the only proven part.**
- `client` is what the caller calls itself: the `x-home-hosted-client` header, an MCP client's own
  name, or `HHOSTED_CLIENT` for the CLI (which also recognises an agent's shell). Anyone can send any
  label, so it is a hint and never grants anything. The UIs show it in quotes.
- `via` is the channel: `ui`, `api`, `cli`, `mcp`, or `open` when authentication is off.
- Changed fields are listed by name, never by value (the [config history](./CLI.md#undoing-a-config-change)
  keeps the values, for `config` accounts). Failed sign-ins and calls without a valid
  credential are left out, so a stranger cannot fill the log. At most 20 refusals a minute are kept for
  one caller.
- It is a record, not a tamper-proof one: anything running as your user can edit the file, or change the
  config files directly without a line here.

Server history and job runs carry the same `account`, `via` and `client`.

### Agent access

**Choose whether the agent is a panel owner.** The skill gives the local invocation, including
`--home` when needed. This is not a credential, but a shell with access to that home can use the
owner CLI independently of account scopes or MCP approval. It can even create another account
(all scopes by default) and print its secret into a transcript. A trusted local operator needs no
new account to inspect or control the panel.

**One account for the agents you trust.** `home-hosted account shared --create` makes `agents` and keeps
its secret in `.hh/.shared-credential` (0600), so agents share one credential you can see, narrow and
revoke. Anything running as your user can read that file. This adds no power to a process that can
already run the owner CLI, but a sandboxed one that can read your home and reach loopback gets the
panel, and with `config` a way to run commands outside its sandbox. The account starts with every scope
but `admin`, so agents can install servers and publish them: `config` runs any command as you, and
`proxy` can put a service on the internet. The panel asks nobody before such a change, so pass
`--scope read,logs,lifecycle` if your agents should not make them.
Every agent shares its name in the [audit log](#who-changed-what), told apart only by the label each
gives itself. Use a separate account when you need proof.
It is used only while no one else can read it; on Windows, that is up to the folder's permissions.
Backups leave the file out: after restoring accounts, run `account shared` and rotate it if it is `stale`.

For a restricted agent, keep the owner shell and panel files inaccessible. Create a separate account
yourself (for example, `home-hosted account create observer --scope read --workspace staging`),
store the bearer privately in the client and connect to the trusted HTTPS API or `/api/mcp`.
Do not have the agent provision itself, or let it read the shared credential. If it did, review the
accounts and revoke unintended access; treat any secret printed in the session as exposed.

### The MCP server holds no power of its own

`POST /api/mcp` runs each tool as its caller, through the matching `/api` route: the credential's
scopes determine `tools/list`; workspace and server limits apply at call time. `home-hosted mcp` on this
machine uses the `run.json` channel like the rest of the CLI, so it acts with every scope unless
`--scope` narrows it. Configure client approval explicitly; the tools that declare
or change a server or job need `config`, which is command execution. The proxy route tools need `proxy`, and
can publish a service on this machine or its network.

Anyone who can make a server log a line can put text in front of an agent. The tools therefore mark
process output as untrusted, between boundary lines a log cannot forge, and remove terminal control
sequences ([CLI.md](./CLI.md#mcp)). That labels the text; it does not stop a model from following it, so
keep the scopes narrow for an agent that reads logs.

## Behind a proxy

`control.auth.trustProxy` decides whose `X-Forwarded-For` names the client:

| Value | Trusts it from | Use when |
| --- | --- | --- |
| `loopback` *(default)* | a proxy on this machine | the panel's own reverse proxy, or nginx/Caddy on the same host. Remote clients get their real address (lockout, logs) and cannot forge one |
| `true` | any peer | the proxy runs on another machine and is the only way in. The client address is then whatever the header says, so the per-address lockout can be dodged (the panel-wide cap still holds); the panel warns at startup |
| `false` | nobody | nothing in front of the panel |

`cookieSecure: auto` (the default) adds `Secure` when the request arrived over https. To terminate TLS
in the panel itself, upload a PEM pair under Global settings → TLS.

## The off-site backup command

[Copying archives off the machine](./BACKUPS.md#a-copy-off-the-machine) runs a program you name, as the
panel's own user. Setting it takes `config` **without a workspace limit**: `config` can already run
commands through servers, jobs and hooks, but the archive this command receives holds every workspace,
which a limited account may not read. The same rule covers the rest of the backup policy and the
automatic-backup password.

The program is started with an argument list, never through a shell, and without the panel's `HHOSTED_*`
variables. Its arguments sit in `settings.json` and are visible to anyone with `read`, so keep
credentials in the tool's own config. A failed command's last lines (of the check, only what it wrote to
stderr) are shown on the Backups page and over the API. A workspace-limited account sees neither those nor
the command, only whether the copies work.

## Secrets on disk

Never in a config file. The state directory (`.hh`) is created `0700` (`up` tightens an older one),
and each of these is `0600`:

| What | Where |
| --- | --- |
| account hashes (and the first-run secret, until it is changed) | `.hh/.control-secrets.json` |
| the [automatic-backup password](./BACKUPS.md#encrypted-automatic-backups), never archived | `.hh/.control-secrets.json` |
| notification tokens, DDNS credentials, server and job secret environment values | `.hh/<workspace>/.secrets.json` |
| the panel's TLS pair | `.hh/.tls/` |
| the running panel's local-channel token | `.hh/run.json` |
| the agents' shared credential, in plain text, once you create it | `.hh/.shared-credential` |

DDNS credentials are additionally sealed with AES-256-GCM under `HHOSTED_DDNS_SECRET`. Its default is
a fixed value, which protects nothing if the state directory is copied — **set your own** if you
commit or share `.hh/`.

### A server's secret environment never enters its config

`servers.config.json` declares only the **names** (`secretEnv`); the values sit in the workspace's
secrets file. A config is copied into backups, printed by `home-hosted status`, served by
`GET /api/state` and pasted into issues, so anything in it should be treated as published.

- A name like `*_TOKEN` or `*_PASSWORD` in plain `env` draws a warning from `add`, `edit`, the MCP tools
  and both UIs' server forms, never a refusal. The edit form can move it: Save then stores the value here.
- `PUT /api/servers/:id/secrets` is **write-only**: it answers `ok` and nothing else.
- The server view reports `secretEnvSet`, the names that have a value; no route returns a value.
- `home-hosted secret` prints a name and a set marker, never a value.
- A name the entry does not declare is refused, so a leftover value cannot reach a child.
- Deploy steps run without these variables unless `deploy.secretEnv` names them. They still run as the
  panel's user, so this is not a sandbox ([SERVERS.md](./SERVERS.md#secrets-and-deploy-steps)).
- **Removing an entry or a job deletes the values it owned**, so a re-created id starts with none.
- The secrets part of a backup carries the file, so a move to a new machine keeps working.

## Plain http on a LAN

`http://192.168.x.x` is not a secure context, so browsers withhold some APIs there. The stock UI
works around the one it uses (copy-to-clipboard), and says so when even the fallback is refused.

## The update check

Off by default. When `control.updateCheck` is on, the panel sends one plain `GET` to
`https://registry.npmjs.org/home-hosted/latest` about once a day: no identity, no version and no custom user
agent, though the registry sees the machine's IP address. The answer is untrusted: size and time are
bounded, redirects are refused, only a stable version above the running one counts, and the upgrade notes
are shown as plain text with a length limit. Nothing from it is run or installed.

## Reporting a vulnerability

Open a private security advisory on
[GitHub](https://github.com/NamesMT/home-hosted/security/advisories/new) rather than a public issue.
