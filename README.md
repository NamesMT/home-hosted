<div align="center">

<img src="docs/branding/logo.svg" alt="home-hosted" width="128" height="128">

# home-hosted

**The control panel for everything you self-host at home.**

<sub>The harness for your servers.</sub>

Point it at the things you run — a gateway, a media server, a bot, a database — and it starts them,
watches them, restarts what dies, and shows you one page of what is going on. Split them into
[workspaces](#-workspaces) when one panel holds more than one setup, and
[bring your own UI](#-bring-your-own-ui-byou) when you want one that fits you exactly.

[![npm](https://img.shields.io/npm/v/home-hosted.svg)](https://www.npmjs.com/package/home-hosted)
[![Downloads](https://img.shields.io/npm/dm/home-hosted.svg)](https://www.npmjs.com/package/home-hosted)
[![CI](https://github.com/NamesMT/home-hosted/actions/workflows/quickcheck.yml/badge.svg)](https://github.com/NamesMT/home-hosted/actions/workflows/quickcheck.yml)
[![License](https://img.shields.io/npm/l/home-hosted.svg)](./LICENSE)
[![Node](https://img.shields.io/node/v/home-hosted.svg)](https://nodejs.org)

[🚀 Quick start](#-quick-start) · [🗂 Workspaces](#-workspaces) · [🧩 Servers](./docs/SERVERS.md) · [⏱ Jobs](./docs/JOBS.md) · [🤖 Agents & API](#-agents-scripts-and-your-own-tools) · [✨ Features](#-features) · [🛠 CLI](#-cli) · [🔔 Notifications](./docs/NOTIFICATIONS.md) · [🌐 Dynamic DNS](./docs/DDNS.md) · [💾 Backups](#-backups) · [🔀 Reverse proxy](./docs/REVERSE_PROXY.md) · [🔐 Security](#-security) · [🎨 BYOU](#-bring-your-own-ui-byou) · [❓ FAQ](#-faq)

</div>

---

<div align="center">

![Eight views of the panel: the stock UI and its reverse proxy, the NOC console, and UI examples](docs/media/tour.gif)

<sub>The stock panel, the [NOC console](./uis/noc-console) that ships alongside it, and UI directions
you could build yourself — <a href="#-bring-your-own-ui-byou">BYOU</a>.</sub>

</div>

---

## 🤔 Why?

You run a handful of services at home. The usual choices are extremes — 🧟 `tmux` sessions you
forget about, 📜 a hand-written systemd unit per service, or 🐳 a whole container orchestrator — plus
😩 the monitoring, the reboots and the day you move to a new machine.

🙂✨ home-hosted sits in between: declare a server once, and it is started, watched, restarted,
alerted on, backed up and shown on one page — whether it is a plain command or a `docker compose`
stack.

```text
                   ┌──────────────────────────────────────┐
   your browser ──▶│  home-hosted  ·  127.0.0.1:3999      │◀── scripts, agents, your own UI
                   │  UI + JSON API + live events (SSE)   │    (Bearer token, OpenAPI)
                   └───────────────┬──────────────────────┘
                                   │  supervises
        ┌──────────────────────────┼──────────────────────────┐
        ▼                          ▼                          ▼
   ┌─────────┐               ┌─────────┐                ┌─────────┐
   │ gateway │               │ files   │                │ bot     │
   │ :4000   │               │ :4010   │                │  ...    │
   └────┬────┘               └─────────┘                └─────────┘
        │ compose up                        restarts ↻ · health ✓ · logs · alerts
        ▼
   ┌────────────┬────────────┬────────────┐
   │  gateway   │  postgres  │   redis    │     + backups · DDNS · reverse proxy (HTTPS)
   └────────────┴────────────┴────────────┘
```

|  |  |
| --- | --- |
| ❌ **"Is it still running?"** | Health, CPU/memory, uptime and live logs per server |
| ❌ **Silent deaths** | Restarted automatically, and you are told — in the panel, Telegram or a webhook |
| ❌ **Fragile reboots** | `autostart` brings the stack back; one `down` stops it all cleanly |
| ❌ **"Move it to the new box"** | One archive — config, secret environment values and declared data — restored on a blank host |
| ✅ **home-hosted** | Declare it once, watch it forever |

It ships with **no servers configured**: a server is a command, its arguments and its environment.

```json
{ "id": "gateway", "command": "node", "args": ["server.js"], "port": 4000, "autostart": true }
```

---

## ⚡ Quick start

```bash
npx home-hosted            # start it (detached) and print the first-run sign-in
npx home-hosted status     # where it is, what is running, the first-run sign-in until you change it
npx home-hosted down       # stop the panel *and* everything it started
```

Open **<http://127.0.0.1:3999>** and sign in with what `up` printed — `sign in as default / <secret>`:
account id `default`, that secret. Set your own under **Global settings → Accounts**. Then supervise something — **➕ Add server** in the panel, or:

```bash
npx home-hosted add web --port 4000 --secret-env DATABASE_URL -- node server.js   # declare it (panel up or not)
npx home-hosted secret set web DATABASE_URL             # its secret, prompted without echo
npx home-hosted start web                               # start it; waits until it answers on 4000
npx home-hosted ls                                      # what this workspace declares
```

<sub>Needs Node 24+; the CLI refuses an older one and names the version it found. `pnpm dlx home-hosted …`
works too.</sub>

> [!IMPORTANT]
> **Before you expose it beyond this machine**, set your own secret (12+ characters) — until then it
> refuses to bind past `127.0.0.1` — *then* bind to `lan` (UI, `settings.json`, or `up --host lan`).
> **Treat an `admin` account as a shell on this machine.** [SECURITY.md](./docs/SECURITY.md).

<details>
<summary><b>📦 Install it instead of npx-ing it</b></summary>

```bash
npm install -g home-hosted      # or: pnpm add -g home-hosted
hh up                           # `hh` is the short name for `home-hosted`
```

Everything it owns lives under `$HHOSTED_HOME/.hh` (default `~/.home-hosted/.hh`). Delete that and
nothing of it is left behind.

</details>

<details>
<summary><b>📁 Keep a whole setup in a git repository</b></summary>

```bash
npx home-hosted init            # every step has a default; --yes takes them all
```

The project's scripts all pass `--home ./state`, and its `.gitignore` commits the server definitions
while keeping secrets, logs, TLS keys and archives local. Clone, `pnpm install`, `pnpm run up` — the
same setup on any machine with Node (`pnpm up` is pnpm's own update command). Give each project its own
panel port (`control.port`) so two can run side by side. Worked example:
**[hhosted-ai-pack](https://github.com/NamesMT/hhosted-ai-pack)**.

</details>

<details>
<summary><b>🧰 Start it at boot: systemd, launchd or Task Scheduler</b></summary>

```bash
hh service install              # a user service: systemd on Linux, launchd on macOS, Task Scheduler on Windows
hh service install --system     # machine-wide, at boot (sudo / an administrator)
hh service status               # installed? running?
hh service uninstall
```

The unit runs `up --foreground` and restarts the panel only after a failure; persistent entries keep
running when it stops. On Linux, a user service waits for a login after a reboot unless you run
`loginctl enable-linger`. Windows without an administrator, `--print`, containers:
[CLI.md](./docs/CLI.md#starting-at-boot).

> [!CAUTION]
> **Under Docker, set the working directory** (`-w`) or `HHOSTED_PROJECT`: relative paths in your
> servers (`cwd`, `{projectDir}`, `dataEnvs`) resolve against it.

</details>

---

## 🤖 Agents, scripts and your own tools

Everything the panel does goes through one HTTP API — the stock UI is just one client of it. Get a
credential, then plain HTTP:

```bash
home-hosted account create monitor --scope read,lifecycle   # prints the secret once

curl -H "Authorization: Bearer monitor:hh_…" http://127.0.0.1:3999/api/state
curl -H "Authorization: Bearer monitor:hh_…" -X POST 'http://127.0.0.1:3999/api/servers/gateway/restart?workspace=default'
curl -N -H "Authorization: Bearer monitor:hh_…" http://127.0.0.1:3999/api/events      # live SSE
```

- **TypeScript:** `import { createClient } from 'home-hosted/client'` — a small client typed from the
  panel's own routes, with the live event stream ([API.md](./docs/API.md#the-typescript-client)).
- **Any other language:** `GET /openapi/spec.json` documents every route (browse at `/openapi/ui`), so an
  OpenAPI generator gives you a typed client.
- **Uptime monitors:** `GET /healthz` needs no credential and is `503` while any server needs attention.

Every endpoint, SSE frame, error code and metric: **[API.md](./docs/API.md)**. An `admin` credential can
run commands as the panel's user, so give a script the least `--scope` it needs.

<details>
<summary><b>🧑‍💻 Pointing an AI agent at it</b></summary>

Give it an account (`home-hosted account create agent --scope read`),
`/openapi/spec.json`, `home-hosted status --json`, and [SERVERS.md](./docs/SERVERS.md) /
[JOBS.md](./docs/JOBS.md) for how entries are declared.

</details>

---

## ✨ Features

### What a plain supervisor does not do

| | |
| --- | --- |
| ♾️ **`persistent: true` survives the panel** | The entry runs under its own tiny supervisor (a **nanny**), so `down`, an upgrade or a crash leaves it serving; the next panel re-attaches |
| 🔗 **`dependsOn` waits for *healthy*** | A dependent starts only once what it needs passes its health probe — a web app never binds before its database accepts connections |
| 🔄 **`onPortConflict: follow`** | A program that restarts itself into a new process is recognised as the entry's own successor and taken over, instead of blocking on its own port |
| 👻 **The orphan list** | A process this panel started that no entry owns any more is listed under **Servers** with a **Stop it** button. Nothing is killed on a guess |

<details>
<summary><b>📋 The full feature list</b></summary>

| | |
| --- | --- |
| 📝 **Hand edits welcome** | Edit `servers.config.json` or `settings.json` in an editor or `git checkout` — picked up in seconds; a file it cannot read is reported and what is running is left alone |
| ♻️ **Auto-restart** | Exponential backoff on crash, with a retry budget that survives a panel restart |
| 🩺 **Health that acts** | TCP or HTTP probes; a card warns after `unhealthyThreshold` failures (default 3). A forced restart is opt-in (`forceRestartAfterMs`). Ports are checked before starting |
| 📜 **Logs** | Live stream, rotated files, search, download, clear |
| 📈 **Resources** | CPU and memory per process tree (summed containers for compose), with an optional memory ceiling |
| 🌡️ **Host vitals** | CPU, memory, swap, disk, temperature and load, with alert thresholds |
| 🔔 **Notifications** | Telegram and webhooks (ntfy, Discord, Slack, …) on crash, unhealthy, recovery, host thresholds and DNS changes |
| 🌐 **Dynamic DNS** | Cloudflare, Namecheap, Porkbun, GoDaddy, Gandi, deSEC, DuckDNS, No-IP and more |
| 🔀 **Reverse proxy** | One Caddy engine with automatic HTTPS: `git.example.com` → a Gitea entry, `panel.example.com` → the panel |
| 💾 **Backups** | Config, secrets and data in one zip — plain or AES-256, scheduled or manual, restorable on a blank host |
| 🚀 **Deploy** | Ordered steps (`git pull`, `pnpm build`, …); a failed step stops the sequence and **leaves the old process running** ([SERVERS.md](./docs/SERVERS.md#deploying)) |
| 🗓 **Scheduled jobs** | A command on a 5-field cron expression whose exit code is the outcome; a failed run notifies like a crash ([JOBS.md](./docs/JOBS.md)) |
| 🔐 **Per-server secrets** | Names in the entry, values in the workspace secrets file (0600) — never in the config, and a backup carries them |
| 🌍 **Translated** | English, Vietnamese, Chinese, Japanese, Spanish, Korean, Russian, French, German |
| 🖥 **Cross-platform** | Linux, macOS and Windows — no shell utilities assumed |

</details>

---

## 🗂 Workspaces

A workspace owns its servers, secrets, logs and settings; listener, auth, backups, TLS and UI stay
panel-wide. The first boot creates `default`. A server id is unique only inside its workspace. A
workspace id is lowercase letters, digits, `-` and `_`, at most 40 characters, and never a Windows
device name (`con`, `nul`, …).

Each workspace has its own **Overview**, **Servers**, **Logs** and **Settings** under `/w/<workspace>`;
**Global overview**, **Global settings** and **Reverse proxy** are panel-wide.

<details>
<summary><b>🗂 What lives where</b></summary>

| | |
| --- | --- |
| panel-wide — `$HHOSTED_HOME/.hh/` | `settings.json` (listener, auth, TLS, host vitals, backups, proxy), `workspaces.json`, `.control-secrets.json` (account and token hashes, 0600), `.tls/`, `.ui/`, `.backups/`, `.logs/`, `.proxy/` (the engine and its state), `run.json` (the live panel, 0600) |
| per workspace — `.hh/<id>/` | `settings.json` (server defaults, logs, notifications, DDNS), `servers.config.json`, `.secrets.json` (0600), `.logs/<id>.log`, `.state/` |

</details>

---

## 🧩 Servers

Add one with **➕ Add server** — presets for Node, Python, Jellyfin, Minecraft, Gitea, MongoDB, Docker
Compose and more fill the form — or write it into the workspace's `servers.config.json`:

```json
{
  "id": "blog",
  "command": "node",
  "args": ["server.js", "--port", "{port}"],
  "cwd": "./apps/blog",
  "port": 8080,
  "bind": "lan",
  "autostart": true,
  "dataEnvs": { "DATA_DIR": "{projectDir}/data/blog" }
}
```

- `command` is a **program, not a shell line** — `"node server.js"` looks for a program of that name.
- `port` turns on the readiness wait, health checks and port-conflict detection.
- `bind` is `local` (`127.0.0.1`), `lan` (`0.0.0.0`) or one of this machine's IPv4 addresses; the
  program reads it as `{host}`.
- `dataEnvs` sets an environment variable *and* marks that directory for backups.

**Every field, placeholder and port-conflict policy, plus Docker Compose and persistent entries:
[SERVERS.md](./docs/SERVERS.md).**

---

## 🛠 CLI

`home-hosted <command>` (or `hh`). `<command> --help` prints what it takes; behaviour in depth:
[CLI.md](./docs/CLI.md).

| command | |
| --- | --- |
| `home-hosted up` / `down` / `restart [<id>]` | start the panel detached; stop it and everything it started; restart it, or one server |
| `home-hosted status` | running? where? how many servers up? every path |
| `home-hosted add <id> -- <command…>` / `ls` | declare a server, or list them — with the panel up or down |
| `home-hosted start` / `stop` / `free-port <id>` | one server, leaving the panel up |
| `home-hosted secret set\|unset\|ls <id> [NAME]` | a server's or job's secret environment; never prints a value |
| `home-hosted import pm2\|compose <file>` | carry a pm2 ecosystem or a compose stack in as entries |
| `home-hosted deploy <id>` / `job ls\|run\|log` | run an entry's deploy steps; list, run or read scheduled jobs |
| `home-hosted logs [<id>]` / `usage` | the panel's console or one server's log; CPU and memory per server |
| `home-hosted backup` | `list`, `create`, `restore` — works with the panel stopped |
| `home-hosted account` / `token` | sign-in accounts and API tokens, without a browser |
| `home-hosted migrate` / `init` | bring configs up to this release; scaffold a project |
| `home-hosted ui-switch` / `ui-update` / `ui-revert` | install, update or remove a custom UI |
| `home-hosted setup-temp` / `service` | CPU temperature on WSL2; start the panel at boot |

<details>
<summary><b>⚙️ Flags: every command</b></summary>

```text
up                [-p/--port <port>] [--host <local|lan|ipv4>] [--open] [--no-autostart] [--foreground] [--print-config]
down              [--with-persistent]
restart           up's flags + [--with-persistent]          (the panel: down, then up)
restart <id>      [-w/--workspace <id>]                     (one server; up's flags are refused)
status            [--json]
logs [<id>]       [--lines <n|all>] [--follow] [--json] [-w/--workspace <id>]
usage             [--json]
start <id>        [-w/--workspace <id>] [--free-port]
stop <id>         [-w/--workspace <id>]
free-port <id>    [-w/--workspace <id>]
add <id>          [--port <n>] [--cwd <dir>] [-w/--workspace <id>] [--persistent] [--autostart] -- <command> [args…]
ls                [-w/--workspace <id>] [--json]
secret set <id> NAME    [--stdin] [-w/--workspace <id>]   (prompts without echo)
secret unset <id> NAME  [-w/--workspace <id>]
secret ls <id>          [-w/--workspace <id>] [--json]
import pm2 <file>       [--confirm] [--dry-run] [--allow-js] [--env <name>] [-w/--workspace <id>] [--json]
import compose <file>   [--confirm] [--dry-run] [--id <id>] [-w/--workspace <id>] [--json]
deploy <id>             [-w/--workspace <id>] [--json]
job ls                  [-w/--workspace <id>] [--json]
job run <id>            [-w/--workspace <id>] [--json]
job log <id>            [-w/--workspace <id>] [--json]
backup list             [--json]
backup create           (--include <ids> | --all) [--exclude <ids>] [--password <text>] [--confirm] [--json]
backup restore          (<name> | --from <path>) (--include <ids> | --all) [--exclude <ids>] [--password <text>] [--confirm] [--json]
account create <id>     [--scope <scopes>] [-w/--workspace <ids>] [--label <text>] [--json]
account ls              [--json]
account secret <id>     (prompts, or HHOSTED_SECRET)
account revoke <id>
account reset [<id>]    [--json]
account disable-auth
token create            --name <name> --scope <scopes> [-w/--workspace <ids>] [--json]
token ls                [--json]
token revoke <id>
migrate                 [--dry-run] [-y/--yes]
init                    [--dir <dir>] [--name <name>] [--pm <pnpm|npm|yarn|bun>] [--no-install] [-y/--yes]
ui-switch               [--repo <owner/name>] [--tag <tag>] [--asset <name>] [--file <path|url>] [--insecure] [--list] [--token <token>] [-y/--yes]
ui-update               [--check] [--tag <tag>] [--asset <name>] [--old] [--repo <owner/name>] [--token <token>] [-y/--yes]
ui-revert               (no flags)
setup-temp              [--wsl [--download | --no-download]] | [--clear]
service [install|uninstall|status]   [--user | --system | --startup] [--print]

every command     --home <dir> --project <dir> -h/--help -v/--version
help <command>    the same as <command> --help
environment       HHOSTED_HOME, HHOSTED_PROJECT, HHOSTED_SECRET, HHOSTED_MIGRATE=allow,
                  HHOSTED_DDNS_SECRET, GITHUB_TOKEN / GH_TOKEN
```

`--scope` is a comma-separated subset of `read`, `lifecycle`, `config`, `proxy`, `admin`.
`--json` prints one document on stdout or nothing (`logs --follow --json` prints one object per line);
refusals go to stderr, so branch on the exit code. A flag a command cannot honour is refused.

</details>

<details>
<summary><b>🧭 Upgrading, and why the panel sometimes refuses to start</b></summary>

```bash
home-hosted migrate --dry-run   # what would change
home-hosted migrate             # asks once before any schema step, keeps a .bak beside each file
```

A newer release always reads an older config. A config it cannot read — a wrong value, a duplicate
id, a newer schema — stops `up` with the exact problem instead of starting on defaults. **Coming from
0.6.x:** run the latest 0.7.x once first. [CLI.md](./docs/CLI.md#upgrading).

</details>

---

## 🔐 Security

**Safe out of the box.** The panel listens on `127.0.0.1` only, behind a secret generated on first
start, and refuses to listen anywhere else — or to be served through its own reverse proxy — until
you set your own of at least 12 characters.

<details>
<summary><b>🛡️ The three things you actually have to do</b></summary>

1. **Set your own secret (12+ characters) before exposing it**, then bind to `lan`.
2. **Treat an API credential as the account it runs as**, with the least scope it needs.
3. **Locked out?** `home-hosted account reset` on the machine prints a fresh secret; no login needed.

How a request is trusted (Host, Origin, "this machine", lockout) and where secrets live:
[SECURITY.md](./docs/SECURITY.md).

</details>

---

## 🔔 Notifications

A message when something happens while you are not looking: a server that gave up restarting, a
failing health check, a recovery, a host threshold, a DNS change — to Telegram chats and webhooks.
**[NOTIFICATIONS.md](./docs/NOTIFICATIONS.md).**

## 🌐 Dynamic DNS

**Workspace settings → Dynamic DNS** keeps hostnames pointed at this machine's public IP; a provider
is called only when the address changed. **[DDNS.md](./docs/DDNS.md).**

## 🔀 Reverse proxy

One Caddy engine in front of everything, installed and supervised by the panel, with automatic HTTPS
(or your own certificates): route a hostname to any server, to an external address, or to the panel.
**[REVERSE_PROXY.md](./docs/REVERSE_PROXY.md).**

---

## 💾 Backups

**Global settings → Backups** takes one `.zip` of the panel and the workspaces you pick — settings,
servers, secrets, declared data — plain or AES-256, on a schedule or by hand, and puts it back.

```bash
home-hosted backup create --all --confirm
home-hosted backup create --all --exclude global:secrets --confirm   # keep credentials out
home-hosted backup restore <name> --all --confirm
home-hosted backup restore --from /media/usb/x.zip --all --confirm
```

Both work with the panel **stopped**. **Not in the archive:** a server's code (its `cwd`) and its
`envFile` — keep the code in git, and declare anything else that must travel in `backupPaths`.

<details>
<summary><b>🚚 One archive is a whole setup — and what not to restore</b></summary>

- Restore on a **blank** home-hosted anywhere: workspaces come back, data lands where *this* machine's
  config says, and `autostart` entries come up. A restore never writes where no config declares.
- **`global:secrets` reinstates the old machine's credentials.** Leave it out, or rotate afterwards.
- **A live database copied file by file can be torn.** Stop it around the backup, or declare
  `dump`/`load` hooks.

Item ids, schedules and retention: [BACKUPS.md](./docs/BACKUPS.md).

</details>

---

## 🎨 Bring your own UI (BYOU)

The panel serves whatever static site is in `$HHOSTED_HOME/.hh/.ui`. **Global settings → Interface**
takes a zip, `home-hosted ui-switch --asset noc-console` installs the NOC console from a release, and
`home-hosted ui-revert` brings back the stock UI if yours breaks.

<details>
<summary><b>🤖 Have an agent build the UI you actually want</b></summary>

> Help me build a UI for `home-hosted`: a nostalgic game theme — servers as a party menu, health as HP
> bars, logs in a text box. Follow `docs/UI_CREATION.md` and `docs/API.md`.

[UI_CREATION.md](./docs/UI_CREATION.md) is the contract: install, `ui.json`, the rules and a checklist.

</details>

---

## ❓ FAQ

<details>
<summary><b>Something is wrong — where do I look?</b></summary>

```bash
home-hosted status            # the overview
home-hosted logs --follow     # the panel's own console — works even when the panel is wedged
home-hosted logs web          # one server's log (-w <workspace> for another workspace)
home-hosted usage             # what is eating the machine
```

</details>

<details>
<summary><b>What happens to my servers when the panel stops?</b></summary>

`down`, `SIGTERM` and `SIGINT` stop every server the panel started. `persistent` entries keep running
under their nanny and are re-attached by the next panel; `down --with-persistent` stops them too. A
panel that is **killed** cannot stop anything, so its servers keep running and the next panel adopts
them — [SERVERS.md](./docs/SERVERS.md#orphaned-processes).

</details>

<details>
<summary><b>Which ports does it use?</b></summary>

The panel: `3999` (`--port` or `control.port`). Your servers: the ports you give them. The reverse
proxy, only when enabled: `80`/`443`, or `4480`/`4443` unprivileged with your router forwarding.

</details>

<details>
<summary><b>I reach the panel through Cloudflare Tunnel / nginx on a public name and get <code>421</code></b></summary>

Add that name to `control.allowedHosts` in `.hh/settings.json` (or **Global settings → Listener**,
reached by IP). IPs and local names never need it.

</details>

---

## 🗂 Working on it

```bash
pnpm install
pnpm dev            # panel :6600 + stock UI dev server :6601, state in .dev-state/ (password: dev)
pnpm run check:fast # while working: lint/types (cached) + only the tests your changes reach
pnpm run check      # before pushing: lint, types, doc links and the full suite with coverage
```

The code layout and the rules for changing it: [AGENTS.md](https://github.com/NamesMT/home-hosted/blob/main/AGENTS.md).

**The docs:** [servers](./docs/SERVERS.md) · [jobs](./docs/JOBS.md) · [CLI](./docs/CLI.md) ·
[API](./docs/API.md) · [backups](./docs/BACKUPS.md) · [reverse proxy](./docs/REVERSE_PROXY.md) ·
[DDNS](./docs/DDNS.md) · [notifications](./docs/NOTIFICATIONS.md) · [security](./docs/SECURITY.md) ·
[building a UI](./docs/UI_CREATION.md).

**Built on home-hosted:** [dsh-home-hosted](https://github.com/NamesMT/dsh-home-hosted) — server
management with boot autostart inside [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).
<sub>PRs to add yours are welcome.</sub>

<div align="center">

**MIT**

</div>
