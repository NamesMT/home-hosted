<div align="center">

<img src="docs/branding/logo.svg" alt="home-hosted" width="128" height="128">

# home-hosted

**The control panel for everything you self-host at home.**

<sub>The harness for your servers — for you, and for the agents you work with.</sub>

Point it at the things you run — a gateway, a media server, a bot, a database — and it starts them,
watches them, restarts what dies, and shows you one page of what is going on. Split them into
[workspaces](#-workspaces) when one panel holds more than one setup, and
[bring your own UI](#-bring-your-own-ui-byou) when you want one that fits you exactly.

It is also the one place that knows your servers, so a script — or a coding agent in a fresh session
— can look instead of guess: **[`hh skills`](#-ai-agents-scripts-and-tools)** teaches them to.

[![npm](https://img.shields.io/npm/v/home-hosted.svg)](https://www.npmjs.com/package/home-hosted)
[![Downloads](https://img.shields.io/npm/dm/home-hosted.svg)](https://www.npmjs.com/package/home-hosted)
[![CI](https://github.com/NamesMT/home-hosted/actions/workflows/quickcheck.yml/badge.svg)](https://github.com/NamesMT/home-hosted/actions/workflows/quickcheck.yml)
[![License](https://img.shields.io/npm/l/home-hosted.svg)](https://github.com/NamesMT/home-hosted/blob/main/LICENSE)
[![Node](https://img.shields.io/node/v/home-hosted.svg)](https://nodejs.org)

[🚀 Quick start](#-quick-start) · [🗂 Workspaces](#-workspaces) · [🧩 Servers](./docs/SERVERS.md) · [⏱ Jobs](./docs/JOBS.md) · [🤖 Agents & API](#-ai-agents-scripts-and-tools) · [✨ Features](#-features) · [🛠 CLI](#-cli) · [🔔 Notifications](./docs/NOTIFICATIONS.md) · [🌐 Dynamic DNS](./docs/DDNS.md) · [💾 Backups](#-backups) · [🔀 Reverse proxy](./docs/REVERSE_PROXY.md) · [🔐 Security](#-security) · [🎨 BYOU](#-bring-your-own-ui-byou) · [❓ FAQ](#-faq)

</div>

---

<div align="center">

![Eight views of the panel: the stock UI and its reverse proxy, the NOC console, and UI examples](docs/media/tour.gif)

<sub>The stock panel, the [NOC console](https://github.com/NamesMT/home-hosted/tree/main/uis/noc-console) that ships alongside it, and UI directions
you could build yourself — <a href="#-bring-your-own-ui-byou">BYOU</a>.</sub>

</div>

---

## 🤔 Why?

Running services on a home server or dev box usually forces a bad trade-off:

- 🧟 Ad-hoc `tmux` sessions and background processes that die on reboot — or get orphaned between
  sessions when a coding agent starts them.
- 📜 Hand-rolled systemd units, plus PM2, plus Caddy and DDNS scripts scattered across `/etc`.
- 🐳 Heavy orchestrators — Kubernetes, Portainer, a full PaaS panel — that take over the machine when
  you just want to run a few apps.

🙂✨ home-hosted sits in the sweet spot: cross-platform, one `npx` command, no Docker, and no separate
Caddy, DDNS or PM2 to babysit. A declared server comes back supervised, HTTPS-routed and backed up,
and your agents get MCP, skills and OpenAPI to inspect and manage it.

<sub>*Scripts and scheduled jobs too: run them on demand or on a cron, and a failure — a crash, a
failing probe, a job that did not finish — reaches your webhook or Telegram instead of waiting for
you to notice.*</sub>

```text
                   ┌──────────────────────────────────────┐
   your browser ──▶│  home-hosted  ·  127.0.0.1:3999      │◀── scripts, agents, your own UI
                   │  UI + JSON API + live events (SSE)   │    (Bearer token, OpenAPI)
                   └───────────────┬──────────────────────┘
                                   │  supervises
        ┌──────────────────────────┼──────────────────────────┐
        ▼                          ▼                          ▼
   ┌─────────┐               ┌─────────┐                ┌─────────┐
   │app-stack│               │ files   │                │ bot     │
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
| ❌ **"Which servers exist?"** | One list, in one place — instead of every session rediscovering your machine |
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
> **Before you expose it beyond this machine**, set your own secret — until then it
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

### 📁 Keep a whole setup in a git repository

Version-control what you run, and the next machine is a clone away.

```bash
npx home-hosted init            # every step has a default; --yes takes them all
```

The project's scripts all pass `--home ./state`, and its `.gitignore` commits the server definitions
while keeping secrets, logs, TLS keys and archives local. Clone, `pnpm install`, `pnpm run up` — the
same setup on any machine with Node (`pnpm up` is pnpm's own update command). Give each project its own
panel port (`control.port`) so two can run side by side. Worked example:
**[hhosted-ai-pack](https://github.com/NamesMT/hhosted-ai-pack)**.

### 🧰 Start it at boot

A reboot should not be the thing that takes your stack down.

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

---

## 🤖 AI Agents, scripts and tools

Great for you, better still for AI agents: the panel already holds what an agent would otherwise
guess, dig for and keep track of — which servers exist, their config, ports and status, and which
process is a stray. It keeps servers alive across chat sessions and harness restarts, so a fresh
session picks up where the last one left off.

<details>
<summary><b>🤖 Teach the agents on this machine</b></summary>

```bash
home-hosted skills          # or: hh skills
```

Writes an [Agent Skills](https://agentskills.io) folder to `~/.agents/skills` (Codex, Cursor, Copilot,
Gemini CLI, OpenCode, …) and `~/.claude/skills` (Claude Code), with the exact command that reaches
*this* panel. `up` keeps it current; `skills uninstall` removes it. More: [CLI.md](./docs/CLI.md#skills).

**A skill teaches; it does not limit access.** A shell with access to the panel home can use the
owner CLI, including creating accounts. For a restricted agent, give it a scoped HTTPS connection
instead and keep the panel home and owner shell out of reach ([security guide](./docs/SECURITY.md#agent-access)).

</details>

<details>
<summary><b>🔌 Connect Claude Code, Codex or any MCP client</b></summary>

Your panel is already running, so this is the whole setup — one command prints the block your client
reads:

```bash
home-hosted mcp --print-config --client claude --scope read,logs  # .mcp.json, plus the one-line `claude mcp add-json`
home-hosted mcp --print-config --client codex --scope read,logs  # [mcp_servers.home-hosted] for ~/.codex/config.toml
home-hosted mcp --print-config --scope read,logs                  # plain mcpServers JSON, for any other client
```

These entries are read-only. Omitting `--scope` grants every tool, including command execution.
Add `lifecycle` for operations, or use HTTP with an account narrowed to named servers
([SECURITY.md](./docs/SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something)).

Tools for servers, logs, lifecycle and jobs, each a call on the panel's own API. An agent on another
machine connects to `POST /api/mcp` with an account's bearer credential instead of a subprocess
([API.md](./docs/API.md#mcp)). More: [CLI.md](./docs/CLI.md#mcp).

</details>

<details>
<summary><b>⏱ See it work: a five-minute demo with a throwaway panel</b></summary>

Choose an unused `./demo` directory and free ports. This panel starts in the background:

```bash
npx home-hosted --home ./demo up --port 6798
npx home-hosted --home ./demo add demo --port 6791 -- node -e "setInterval(() => console.error('demo: cannot reach the database'), 1000)"
npx home-hosted --home ./demo start demo          # never answers 6791, so it reports unhealthy
```

Hand an agent that panel, **read-only**, and ask it *"What is running, and why is the demo
unhealthy?"*:

```bash
npx home-hosted --home ./demo mcp --print-config --client claude --scope read,logs   # or --client codex
```

A good answer names `demo`, quotes `demo: cannot reach the database`, and offers to restart it. With
`read,logs` it cannot restart anything — that is the point of the first run. Then decide what it may do:

```bash
npx home-hosted --home ./demo account create agent --scope read,logs,lifecycle --servers demo
```

This creates a **separate HTTP credential**. It does not change the stdio entry. To use it, configure
the client for this panel’s trusted HTTPS `/api/mcp` endpoint and supply the bearer through its
secret store. `--servers demo` narrows direct starts, stops, restarts and deploys, not jobs or
free-port. See [account limits](./docs/SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something).

When done, remove the client entry and run `npx home-hosted --home ./demo down` **before** deleting
the demo directory.

</details>

Everything the panel does goes through one HTTP API — the stock UI is just one client of it. Get a
credential, then use the API (loopback shown; use trusted HTTPS remotely). Supply `HHOSTED_TOKEN`
privately in the environment as `monitor:<secret>` and keep shell tracing off:

```bash
home-hosted account create monitor --scope read,lifecycle   # prints the secret once
# or `home-hosted account shared --create`: one account for every agent on this machine

hh_api() {
  test -n "$HHOSTED_TOKEN" || return 1
  printf 'Authorization: Bearer %s\n' "$HHOSTED_TOKEN" | curl -q --noproxy 127.0.0.1 -NsS --fail-with-body -H @- -X "$1" "http://127.0.0.1:3999/api/$2"
}
hh_api GET state
hh_api POST 'servers/gateway/restart?workspace=default'
hh_api GET events      # live SSE
```

- **TypeScript:** `import { createClient } from 'home-hosted/client'` — a small client typed from the
  panel's own routes, with the live event stream ([API.md](./docs/API.md#the-typescript-client)).
- **Any other language:** `GET /openapi/spec.json` documents every route (browse at `/openapi/ui`), so an
  OpenAPI generator gives you a typed client.
- **Uptime monitors:** `GET /healthz` needs no credential and is `503` while any server needs attention.

Every endpoint, SSE frame, error code and metric: **[API.md](./docs/API.md)**. An `admin` credential can
run commands as the panel's user, so give a script the least `--scope` it needs.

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
| 🔔 **Told about new releases** | Opt-in: a daily look at the npm registry, a quiet notice with what you must do when upgrading; it [never installs anything](docs/CLI.md#hearing-about-a-new-release) |
| ♻️ **Auto-restart** | Exponential backoff on crash, with a retry budget that survives a panel restart |
| 🩺 **Health that acts** | TCP or HTTP probes; a card warns after `unhealthyThreshold` failures (default 3). A forced restart is opt-in (`forceRestartAfterMs`). Ports are checked before starting |
| 📜 **Logs** | Live stream, rotated files, search, download, clear |
| 📈 **Resources** | CPU and memory per process tree (summed containers for compose), with an optional memory ceiling |
| 🌡️ **Host vitals** | CPU, memory, swap, disk, temperature and load, with alert thresholds |
| 🔔 **Notifications** | Telegram and webhooks (ntfy, Discord, Slack, …) on crash, unhealthy, recovery, host thresholds and DNS changes |
| 🌐 **Dynamic DNS** | Cloudflare, Namecheap, Porkbun, GoDaddy, Gandi, deSEC, DuckDNS, No-IP and more |
| 🔀 **Reverse proxy** | One Caddy engine with automatic HTTPS: `git.example.com` → a Gitea entry, `panel.example.com` → the panel |
| 💾 **Backups** | Config, secrets and data in one zip — plain or AES-256, scheduled or manual, restorable on a blank host. Each can be [copied off the machine](./docs/BACKUPS.md#a-copy-off-the-machine) and checked |
| 🚀 **Deploy** | Ordered steps (`git pull`, `pnpm build`, …); a failed step stops the sequence and **leaves the old process running** ([SERVERS.md](./docs/SERVERS.md#deploying)) |
| 🗓 **Jobs** | Run reusable commands on demand or on a 5-field cron schedule. Get notified when a run fails ([JOBS.md](./docs/JOBS.md)) |
| 🔐 **Per-server secrets** | Names in the entry, values in the workspace secrets file (0600) — never in the config, and a backup carries them |
| 🌍 **Translated** | English, Vietnamese, Chinese, Japanese, Spanish, Korean, Russian, French, German |
| 🖥 **Cross-platform** | Linux, macOS and Windows — no shell utilities assumed |
| 🤖 **Discoverable by agents** | `hh skills` teaches the coding agents on this machine what the panel knows, so they act through it instead of guessing |
| 🔌 **MCP server** | `hh mcp` (stdio) or `POST /api/mcp` (HTTP) hands an AI tool the panel's servers, logs and lifecycle as tools, limited by the credential's scopes |

</details>

---

## 🗂 Workspaces

A workspace owns its servers, secrets, logs and settings; listener, auth, backups, TLS and UI stay
panel-wide. The first boot creates `default`. A server id is unique only inside its workspace. A
workspace id is lowercase letters, digits, `-` and `_`, at most 40 characters, and never a Windows
device name (`con`, `nul`, …).

Each workspace has its own **Overview**, **Servers**, **Logs** and **Settings** under `/w/<workspace>`;
**Global overview**, **Global settings** and **Reverse proxy** are panel-wide. Edits on the settings
and proxy pages apply on **Save** (a "Pending save" badge marks them; the proxy's engine buttons act at
once), and leaving with unsaved edits asks first. List fields take one entry per line.

<details>
<summary><b>🗂 What lives where</b></summary>

| | |
| --- | --- |
| panel-wide — `$HHOSTED_HOME/.hh/` | `settings.json` (listener, auth, TLS, host vitals, backups, proxy), `workspaces.json`, `.control-secrets.json` (account and token hashes, 0600), `.shared-credential` (what local agents sign in with, 0600), `.tls/`, `.ui/`, `.backups/`, `.logs/`, `.proxy/` (the engine and its state), `run.json` (the live panel, 0600), `.alerts/` (which panel alerts are standing), `agent-skills.json` (the `skills --dir` directories `up` keeps current), `update-check.json` (the opt-in update check's last answer) |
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
| `home-hosted status` | running? where? every server, what needs attention and why; paths and local API access |
| `home-hosted add <id> -- <command…>` / `ls [--all] [--port <n>]` | declare a server, or list one workspace's or every one's, or who has a port — with the panel up or down |
| `home-hosted show <id> [--events <n>]` / `edit <id> --set key=value` / `rm <id>` | read (with its health and past events), change any field of, or remove a server — with the panel up or down |
| `home-hosted workspace ls\|add\|rename\|rm` | manage workspaces |
| `home-hosted start` / `stop` / `free-port <id>` | one server, leaving the panel up (`--json` for its state after) |
| `home-hosted secret set\|unset\|ls <id> [NAME]` | a server's or job's secret environment; never prints a value |
| `home-hosted import pm2\|compose <file>` | carry a pm2 ecosystem or a compose stack in as entries |
| `home-hosted deploy <id>` / `job ls\|run\|log` | run an entry's deploy steps; list, run or read scheduled jobs |
| `home-hosted logs [<id>]` / `usage` | the panel's console or one server's log (`--search`, `--stream`, `--since`); CPU and memory per server |
| `home-hosted backup` | `list`, `create`, `restore` — works with the panel stopped |
| `home-hosted account` / `token` | sign-in accounts and API tokens, without a browser |
| `home-hosted migrate` / `init` | bring configs up to this release; scaffold a project |
| `home-hosted ui-switch` / `ui-update` / `ui-revert` | install, update or remove a custom UI |
| `home-hosted setup-temp` / `service` | CPU temperature on WSL2; start the panel at boot |
| `home-hosted skills` | install, refresh, export or remove the agent skill (`skills status`, `skills uninstall`, `--target`, `--dir`, `skills export`) |
| `home-hosted mcp` | serve the panel to an AI tool as an MCP server over stdio (`--print-config`, `--scope`) |

Every command takes `--help` (`home-hosted add --help`) for its own flags, and `home-hosted --help`
lists them all. `--json` prints one document. Scripting rules and exit codes:
[CLI.md](./docs/CLI.md#for-scripts).

**Upgrading:** a newer release reads an older config; `home-hosted migrate --dry-run` shows what it
would change, and a config it cannot read stops `up` with the exact problem —
[CLI.md](./docs/CLI.md#upgrading).

---

## 🔐 Security

**Safe out of the box.** The panel listens on `127.0.0.1` only, behind a secret generated on first
start, and refuses to listen anywhere else — or to be served through its own reverse proxy — until
you set your own.

For LAN access, change the first-run secret in **Global settings → Accounts**. A custom secret of
fewer than 8 characters is accepted, but every sign-in is flagged as weak until you replace it. Use a
long, unique one.

See [Security](./docs/SECURITY.md) for account scopes, recovery and secret storage.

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
home-hosted backup restore <name> --all --confirm
```

Both work with the panel **stopped**. A server's code and its `envFile` are not in the archive, and
`global:secrets` carries the old machine's accounts. Item ids, encryption, schedules and what not to
restore: **[BACKUPS.md](./docs/BACKUPS.md)**.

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

Building, testing and the dev server: [CONTRIBUTING.md](https://github.com/NamesMT/home-hosted/blob/main/CONTRIBUTING.md).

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
