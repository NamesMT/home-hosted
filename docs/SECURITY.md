# Security

**Safe out of the box.** The panel listens on `127.0.0.1` only, behind an account. It refuses to listen anywhere else, or to be
served through its own reverse proxy, until you replace the first-run secret.

## The three things you actually have to do

1. **Set your own secret before you expose the panel.** The first `up` creates an account `default` and prints its secret;
   `home-hosted status` shows it until you change it (Global settings → Authentication, or
   `home-hosted account secret default`). Make it long and unique, then bind to `lan` in the UI, the config or
   `up --host lan`.
2. **Treat an `admin` or `config` account as the user the panel runs as**: both can run any command. Give a script the least it
   needs (`--scope read`, or `lifecycle` for a deploy hook), and revoke it when it may have leaked.
3. **Forgot the secret?** Run `home-hosted account reset` on the machine: it prints a new one. No credential can reset another's
   secret through the API.

`home-hosted account disable-auth` switches sign-in off: only this machine then reaches the panel. `enable-auth` switches it on.

## How a request is trusted

| Check | Rule |
| --- | --- |
| **Host** | an IP, `localhost`, a single-label or local-suffix name (`.local`, `.lan`, `.home.arpa`, …), a proxy route that serves the panel, or a name in `control.allowedHosts`. Otherwise `421` |
| **Origin** | a write with a cookie from another origin is refused (`403 CROSS_ORIGIN`). Cookies are `HttpOnly` and `SameSite=Strict` |
| **Credential** | a session cookie, or `Authorization: Bearer <id>:<secret>` |
| **"This machine"** | a loopback request with **no** forwarding header (`Forwarded`, `X-Forwarded-*`, `X-Real-IP`). Only such a request may use the local control channel, or `/api` without a credential while no account is in force |

**Do not put the panel behind a proxy that removes the forwarding headers**: its visitors would look like this machine.

Behind an **external** proxy or tunnel on a public name, add the name to `control.allowedHosts` in `.hh/settings.json`, or under
Global settings → Listener, reached by IP.

## Accounts, sessions and lockout

An **account** is an `id` and a `secret` that open a browser session and work as `Authorization: Bearer <id>:<secret>`.

- Only a hash is stored; the secret is shown once. The id is not secret. A wrong id and a wrong secret get the same answer.
- **Let the panel generate secrets for API clients** (`home-hosted account create <id>`). One you choose costs tens of
  milliseconds on every bearer request.
- **Sessions** are in memory and end when idle. Changing a secret signs out the account's other sessions; any other change to the
  account ends them all.
- **Managing accounts over the API needs a signed-in session with `admin`** (`403 SESSION_REQUIRED` / `TOKEN_SCOPE`). So do
  switching authentication off, installing a custom UI and restoring `global:secrets`. This does not restrain a command that runs
  as the panel's user.
- **You cannot lock yourself out:** revoking the account you use (`CANNOT_REVOKE_SELF`), the last one that can sign in
  (`LAST_ACCOUNT`) or the last `admin` (`LAST_ADMIN`) is refused.
- **Failed sign-ins lock out the client's address**, for up to 15 minutes. After 100 in 10 minutes from anywhere, every sign-in is
  `429` until the window closes. `home-hosted account reset` on the machine always works.
  **Wrong bearer credentials count too**: a script with an old secret can lock out its whole address, and a correct one then gets
  `401`.

**Two-step sign-in** (Global settings → Authentication) also asks for a code from an authenticator app.

- Such an account is refused as a **bearer credential**: give scripts their own. The shared `agents` account cannot have it.
- Ten recovery codes, shown once, each replace the app one time. Using one sends an [alert](./NOTIFICATIONS.md#panel-wide-alerts).
- Five wrong codes pause the second step for a minute, doubling up to an hour, and send an alert: **whoever guesses codes has the
  secret**.
- Lost both? `home-hosted account edit <id> --no-two-step` on the machine, or `account reset`.
- The app's key is readable in `.hh/.control-secrets.json` (0600) and in backups with the panel's secrets. Restoring one brings
  back its two-step state, used recovery codes included.

**Upgrading from passwords and tokens:** the password becomes `default` with every scope, and each token an account with its own id
and scopes. `home-hosted account ls` shows them.

## An account is scoped, and the scopes mean something

| scope | what it allows |
| --- | --- |
| `read` | state, configuration, logs, metrics and live feeds; not accounts or archive downloads |
| `logs` | server and job output only |
| `lifecycle` | `read` plus start, stop, restart, deploy, free a port, clear logs and run or stop jobs |
| `config` | `read` plus server, job, workspace and settings changes, and backups (only without a workspace limit). **It runs commands as the panel's user** |
| `proxy` | changes to the reverse proxy: the engine, its routes and its certificates. It does not include `read`: give `read,proxy` to list routes |
| `apps` | open the apps [a proxy route guards with a sign-in](./REVERSE_PROXY.md#who-may-open-an-app), and nothing in the panel; only `admin` includes it |
| `admin` | everything, including accounts, the audit log, the panel's TLS pair, switching authentication off, a UI install and restoring secrets |

Scopes apply to sessions and bearer credentials. The local CLI acts with every scope.

**Which to give.** `read` for diagnosis, `logs` for output only: both can expose what applications print. `lifecycle` to operate.
`config` only to someone you would give a shell.

> [!WARNING]
> **`config` is as strong as `admin` on this machine**, inside its workspaces: a job, an entry or, without a workspace limit, the
> temperature command runs anything. Treat a leaked `config` or `admin` credential as that user until you revoke it.

**Access that ends by itself.** `home-hosted account grant agents --scope admin --for 1h` (or **Accounts → Edit → Temporary
access**) adds scopes for up to 7 days; `--end` drops them early. `admin` held only this way cannot manage accounts, switch
authentication off, install a UI or restore the panel's credentials. What the account changed meanwhile stays.

**What `read` can see.** It includes the **proxy table** (hostnames and their targets) and the **DDNS** provider, zone and account
names, never a credential. `GET /api/host/temperature` runs `host.tempCommand`, at most once every few seconds.

### Workspace limits

An account limited to workspaces cannot act on others. Without `?workspace=`, a route means the default workspace and is checked as
such. Panel-wide reads are cut down:

| Surface | What a limited account gets |
| --- | --- |
| `GET /api/events` | its own workspaces' frames and state (another workspace is `403 TOKEN_SCOPE`) |
| `GET /api/metrics` | its own workspaces' series |
| `GET /api/state`, `GET /api/workspaces` | its own workspaces; of backups, only whether they work |
| `GET /api/settings` | the panel-wide settings, with backups cut down the same way |
| `GET /api/proxy` | its own routes and DNS accounts |
| `PATCH /api/proxy` | only its own routes: another workspace's row is `403 TOKEN_SCOPE`, and rows it may not touch are kept |
| backups | `403 TOKEN_SCOPE`: an archive holds every workspace |

**A workspace limit does not cover panel-wide settings**, except the backup policy and the temperature command, or the proxy
engine's own settings. A limited account can also create a workspace.

**Listing backups needs `read`; downloading one needs `config`**: an archive holds every secret in the clear, unless encrypted.

### Server limits

An account limited to `web` (`--servers web`) starts, stops, restarts, deploys and snoozes `web`, reads its usage, and reads and clears its logs.
Starting or stopping all servers at once is refused.
Other servers' are `403 TOKEN_SCOPE` and left out of log lists, search and events, and no job's output is readable. It still sees
every server's status. Add `--workspace` when another workspace has the same id.

**It is not a sandbox:**

- Starting `web` starts what it depends on.
- Freeing a port (which can end an unrelated process or container), stopping orphans and running or stopping jobs are not limited.
- **It does not narrow `config`**: whoever may change servers can add one that reads any file.

### What answers without an account

- `GET /healthz`: whether everything is up, and nothing else.
- `POST /_hook/deploy/<workspace>/<id>`: a [push webhook](./SERVERS.md#deploying-on-a-push) you set up. It starts that server's
  deploy steps and nothing else, for a request signed with its secret (HMAC-SHA256; GitLab sends the secret itself, so use https).
  A captured request can be sent again.

### Who changed what

`.hh/.logs/audit.ndjson` (0600, rotated at 5 MiB) has one line for each change asked for over the panel, the API, the CLI and MCP,
worked or refused. See Global settings → Authentication, or `GET /api/audit` (`admin`, no workspace limit).

- `account` is the account that signed in or sent the credential. **It is the only proven part.**
- `client` is what the caller calls itself: the `x-home-hosted-client` header, an MCP client's name or `HHOSTED_CLIENT`. Anyone can
  send any label.
- `via` is `ui`, `api`, `cli`, `mcp`, or `open` when authentication is off.
- Changed fields are named, without values; the [config history](./CLI.md#undoing-a-config-change) keeps those.
- Failed sign-ins and calls without a credential are left out. At most 20 refusals a minute are kept per caller.
- **It is not tamper-proof**: anything running as your user can edit it, or change the config files without a line here.

Server history and job runs carry the same `account`, `via` and `client`.

### Agent access

**An agent with a shell as your user is a panel owner.** The CLI needs no credential and acts with every scope. Neither account
scopes nor MCP approval restrain it. It can even create an account and print its secret into a transcript.

**For agents you trust**, `home-hosted account shared --create` makes one account, `agents`, that you can see, narrow and revoke.

- It starts with every scope but `admin`: `config` runs any command as you, and `proxy` can put a service on the internet. **The
  panel asks nobody before such a change**, so pass `--scope read,logs,lifecycle` if agents should not make them.
- Its secret is in `.hh/.shared-credential` (0600), readable by anything that runs as you. A sandboxed program that can read your
  home and reach loopback gets the panel, and with `config` a way out of its sandbox. On Windows it depends on the folder's
  permissions.
- The [skill](./CLI.md#skills) asks an agent that uses the CLI to keep to this account's scopes and limits. That is guidance:
  nothing stops an agent that ignores it. With no shared account, no limits apply.
- Every agent shares its name in the [audit log](#who-changed-what). Use separate accounts when you need proof.
- Backups leave the file out: after restoring accounts, run `account shared`, and `--rotate` if it is `stale`.

**For an agent you want to restrict**, keep your shell and the panel's files out of its reach. Create an account yourself
(`home-hosted account create observer --scope read --workspace staging`), store the credential privately in the client, and connect to
the HTTPS API or `/api/mcp`. Do not let the agent make its own. If it did, or saw a secret, revoke that account.

### The MCP server holds no power of its own

- `POST /api/mcp` runs each tool as its caller, with that credential's scopes and limits.
- `home-hosted mcp` acts with every scope unless `--scope` narrows it.
- Tools that change servers or jobs need `config`, which runs commands. Proxy route tools need `proxy`, which can publish a
  service. Set up your client's approval for them.
- **Anyone who can make a server log a line can put text in front of an agent.** The tools
  [mark process output as untrusted](./CLI.md#mcp), but a model may still follow it: keep the scopes narrow for an agent that reads
  logs.

## Behind a proxy

`control.auth.trustProxy` decides whose `X-Forwarded-For` names the client:

| Value | Trusts it from | Use when |
| --- | --- | --- |
| `loopback` *(default)* | a proxy on this machine | the panel's own reverse proxy, or nginx or Caddy on the same host |
| `true` | any peer | the proxy runs on another machine and is the only way in. A client can then forge its address and dodge the per-address lockout |
| `false` | nobody | nothing in front of the panel |

`cookieSecure: auto` (the default) adds `Secure` when the request came over https. For TLS in the panel itself, upload a PEM pair
under Global settings → TLS.

## The off-site backup command

[Copying archives off the machine](./BACKUPS.md#a-copy-off-the-machine) runs a program as the panel's user, on an archive that holds
every workspace. Setting it, and the rest of the backup policy, takes `config` **without a workspace limit**.

- It gets an argument list, no shell, and none of the panel's `HHOSTED_*` variables.
- **Its arguments are visible to anyone with `read`**: keep credentials in the tool's own config.
- A failed command's last lines are shown on the Backups page and over the API, but not to a workspace-limited account.

## Secrets on disk

Never in a config file. The state directory (`.hh`) is `0700`, and each of these is `0600`:

| What | Where |
| --- | --- |
| account hashes (and the first-run secret, until it is changed) | `.hh/.control-secrets.json` |
| the [automatic-backup password](./BACKUPS.md#encrypted-automatic-backups), never archived | `.hh/.control-secrets.json` |
| notification tokens, DDNS credentials, server and job secret environment values | `.hh/<workspace>/.secrets.json` |
| the panel's TLS pair | `.hh/.tls/` |
| the running panel's local-channel token | `.hh/run.json` |
| the agents' shared credential, in plain text, once you create it | `.hh/.shared-credential` |

DDNS credentials are also sealed under `HHOSTED_DDNS_SECRET`. **Set your own** if you commit or share `.hh/`: the default protects
nothing.

### A server's secret environment never enters its config

`servers.config.json` declares only the **names** (`secretEnv`). **Treat a config as public**: it is in backups, `GET /api/state` and
command output.

- A name like `*_TOKEN` or `*_PASSWORD` in plain `env` draws a warning, never a refusal. The edit form can move it.
- No route or command returns a value. `PUT /api/servers/:id/secrets` answers `ok`; the view's `secretEnvSet` lists the names that
  have one.
- Deploy steps run without these variables unless `deploy.secretEnv` names them. That is
  [not a sandbox](./SERVERS.md#secrets-and-deploy-steps).
- Removing an entry or a job deletes its values.
- A backup with the workspace's secrets carries them.

## Plain http on a LAN

`http://192.168.x.x` is not a secure context, so browsers withhold some APIs. The stock UI has a fallback for copying to the
clipboard, and says so when that fails too.

## The update check

Off by default. With `control.updateCheck` on, the panel sends one `GET` to `https://registry.npmjs.org/home-hosted/latest` about once a
day, with no identity and no version. The registry sees the machine's IP address. Nothing from the answer is run or installed.

## Reporting a vulnerability

Open a private security advisory on [GitHub](https://github.com/NamesMT/home-hosted/security/advisories/new), not a public issue.
