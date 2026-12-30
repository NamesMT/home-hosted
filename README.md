<div align="center">

<img src="docs/branding/logo.svg" alt="home-hosted" width="128" height="128">

# home-hosted

**The control panel for everything you self-host at home.**

<sub>The harness for your servers — for you, and for the agents you work with.</sub>

[![npm](https://img.shields.io/npm/v/home-hosted.svg)](https://www.npmjs.com/package/home-hosted) [![Downloads](https://img.shields.io/npm/dm/home-hosted.svg)](https://www.npmjs.com/package/home-hosted) [![CI](https://github.com/NamesMT/home-hosted/actions/workflows/quickcheck.yml/badge.svg)](https://github.com/NamesMT/home-hosted/actions/workflows/quickcheck.yml) [![License](https://img.shields.io/npm/l/home-hosted.svg)](https://github.com/NamesMT/home-hosted/blob/main/LICENSE) [![Node](https://img.shields.io/node/v/home-hosted.svg)](https://nodejs.org)

[Quick start](#-quick-start) · [HTTPS](#-add-https) · [Agents](#-built-for-ai-agents) · [CLI](docs/CLI.md) · [API](docs/API.md) · [Security](docs/SECURITY.md) · [FAQ](#-faq)

</div>

<div align="center">

![Eight views of the panel: the stock UI and its reverse proxy, the NOC console, and UI examples](docs/media/tour.gif)

<sub>The stock panel, the [NOC console](https://github.com/NamesMT/home-hosted/tree/main/uis/noc-console) that ships alongside it, and UI directions
you could build yourself — <a href="#-bring-your-own-ui-byou">BYOU</a>.</sub>

</div>

<a name="-why"></a>
<a name="-features"></a>
<a name="what-a-plain-supervisor-does-not-do"></a>

## ✨ Why home-hosted?

Give home-hosted the command you already run. It watches the process, keeps its logs and shows you what needs attention. Start with a single app or group a whole stack in a workspace.

- **Keep services running** through panel upgrades with `persistent: true`.
- **Wait for a healthy database** before starting a dependent app.
- **Publish a service** with automatic HTTPS and dynamic DNS.
- **Trace a failure** through logs, health checks and resource history.
- **Take your setup with you** with scheduled backups of configuration, secrets and declared data.

<details>
<summary><b>How the panel, workspaces and processes fit together</b></summary>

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

</details>

<details>
<summary><b>📋 The full feature list</b></summary>

| | |
| --- | --- |
| 📝 **Hand edits welcome** | Edit `servers.config.json` or `settings.json` in an editor or `git checkout` — picked up in seconds; a file it cannot read is reported and what is running is left alone |
| 🔔 **Told about new releases** | Opt-in: a daily look at the npm registry, a quiet notice with what you must do when upgrading; it [never installs anything](docs/CLI.md#hearing-about-a-new-release) |
| ♻️ **Auto-restart** | Exponential backoff on crash, with a retry budget that survives a panel restart |
| 🩺 **Health that acts** | TCP or HTTP probes; a card warns after `unhealthyThreshold` failures (default 3). A forced restart is opt-in (`forceRestartAfterMs`). Ports are checked before starting |
| 📜 **Logs** | Live stream, rotated files, search, download, clear |
| 📈 **Resources** | CPU and memory per process tree (summed containers for compose), with [7 days of history](./docs/SERVERS.md#cpu-and-memory-history) and an optional memory ceiling |
| 🌡️ **Host vitals** | CPU, memory, swap, disk, temperature and load, with alert thresholds |
| 🔔 **Notifications** | Telegram and webhooks (ntfy, Discord, Slack, …) on crash, unhealthy, recovery, host thresholds, DNS changes, failed backups, expiring certificates and access changes, with quiet hours and a snooze per server ([NOTIFICATIONS.md](./docs/NOTIFICATIONS.md)) |
| 🌐 **Dynamic DNS** | Cloudflare, Namecheap, Porkbun, GoDaddy, Gandi, deSEC, DuckDNS, No-IP and more; called only when your address changed ([DDNS.md](./docs/DDNS.md)) |
| 🔀 **Reverse proxy** | One Caddy engine, installed and supervised by the panel, with automatic HTTPS or your own certificates: `git.example.com` → a Gitea entry, `panel.example.com` → the panel ([REVERSE_PROXY.md](./docs/REVERSE_PROXY.md)) |
| 💾 **Backups** | Config, secrets and data in one zip — plain or AES-256, scheduled or manual, restorable on a blank host. Each can be [copied off the machine](./docs/BACKUPS.md#a-copy-off-the-machine) and checked |
| 🚀 **Deploy** | Ordered steps (`git pull`, `pnpm build`, …); a failed step stops the sequence and **leaves the old process running**; the app's secrets are kept from the steps. By hand or on every push ([SERVERS.md](./docs/SERVERS.md#deploying)) |
| 🗓 **Jobs** | Run reusable commands on demand or on a 5-field cron schedule. Get notified when a run fails ([JOBS.md](./docs/JOBS.md)) |
| 🔐 **Per-server secrets** | Names in the entry, values in the workspace secrets file (0600) — never in the config, and a backup carries them |
| 🌍 **Translated** | English, Vietnamese, Chinese, Japanese, Spanish, Korean, Russian, French, German |
| 🖥 **Cross-platform** | Linux, macOS and Windows — no shell utilities assumed |

</details>

<a name="-cli"></a>

## ⚡ Quick start

**1. Run a web server.** With Node.js 24+ and port 4000 free, try this in Bash or PowerShell.

```sh
npx home-hosted up
npx home-hosted add hello --port 4000 --autostart -- node -e "require('node:http').createServer((req,res)=>res.end('Hello from home-hosted')).listen(4000,'127.0.0.1')"
npx home-hosted start hello
```

Open [the app](http://127.0.0.1:4000) to see **Hello from home-hosted**. Open [the panel](http://127.0.0.1:3999) with the credentials printed by `up`. Change the first-run secret under **Global settings → Authentication**.

### 🌐 Add HTTPS

**2. Give it a public address.** On a fresh setup, point your hostname at your public IP. Forward TCP **80 → 4480** and **443 → 4443** to this machine. Leave the panel and app ports private.

<details>
<summary><b>Changing public IP? Set up dynamic DNS with the CLI</b></summary>

Home-hosted can keep the same hostname pointed at your home IPv4 address. Here’s an example for a domain managed by Cloudflare.

**Before storing credentials**, set a private, persistent `HHOSTED_DDNS_SECRET` in the panel’s environment and restart the panel with it. The built-in key offers no protection. On the fresh demo, `npx home-hosted down` followed by `npx home-hosted up` restarts the panel and its autostart service.

Create a Cloudflare API token scoped to your zone with **Zone → DNS → Edit** and **Zone → Zone → Read**. Replace the hostname below. Enter the token at the hidden prompt and press Enter to skip the legacy email and key.

```sh
npx home-hosted ddns account cf --provider cloudflare
npx home-hosted ddns credentials cf
npx home-hosted ddns add hello.example.org --account cf
npx home-hosted ddns on
npx home-hosted ddns status
```

This enables updates for the whole workspace. Wait for the A record to resolve to your public IPv4 address before continuing. DDNS still needs the IPv4 port forwarding above.

For dual stack, first verify the proxy is reachable over IPv6 on ports 80 and 443. Then run `npx home-hosted ddns settings --ipv6 on` and `npx home-hosted ddns edit hello.example.org --types A,AAAA`. [IPv6 and other providers](docs/DDNS.md)

</details>

Replace the email and hostname below. **This route is public** so use the demo or an app intended for public access.

```sh
npx home-hosted proxy install
npx home-hosted proxy on --email you@example.org --http-port 4480 --https-port 4443
npx home-hosted proxy add hello --host hello.example.org --server hello
```

Once Caddy obtains the certificate, open **https://hello.example.org** with your hostname. You should see the same greeting over HTTPS.

[Proxy guide](docs/REVERSE_PROXY.md) · [Restrict access](docs/REVERSE_PROXY.md#who-may-open-an-app) · [Real example with y3p](https://y3p.app/server#with-home-hosted)

<details>
<summary><b>Check HTTPS or remove the demo</b></summary>

Run `npx home-hosted proxy ls` to check the route and certificate. If the hostname fails, check DNS and port forwarding first.

These commands remove the demo route, stop the service and delete its definition and logs.

```bash
npx home-hosted proxy rm hello --yes
npx home-hosted rm hello --yes
```

These commands leave the proxy and DDNS running. Stop tracking the demo with `npx home-hosted ddns rm hello.example.org` (substitute your hostname) and delete its record at your DNS provider if no longer needed. Remove the router forwards if you no longer need them.

</details>

<details>
<summary><b>📦 Install it instead of npx-ing it</b></summary>

```bash
npm install -g home-hosted      # or: pnpm add -g home-hosted
hh up                           # `hh` is the short name for `home-hosted`
```

Panel state lives under `$HHOSTED_HOME/.hh` (default `~/.home-hosted/.hh`). Boot services and installed agent skills live separately.

Use `hh --help` or `hh <command> --help`. [CLI reference](docs/CLI.md) · [JSON and exit codes](docs/CLI.md#for-scripts) · [Upgrading](docs/CLI.md#upgrading)

</details>

<details>
<summary><b>📁 Keep your setup in a Git repository</b></summary>

Version-control what you run, and the next machine is a clone away.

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
<summary><b>🧰 Start the panel at boot</b></summary>

```bash
hh service install              # a user service: systemd on Linux, launchd on macOS, Task Scheduler on Windows
hh service install --system     # machine-wide, at boot (sudo / an administrator)
hh service status               # installed? running?
hh service uninstall
```

If the panel is already running, `hh down` first. On Linux, a user service waits for a login after a reboot unless you
run `loginctl enable-linger`. Windows without an administrator, containers: [CLI.md](./docs/CLI.md#starting-at-boot).

</details>

> [!CAUTION]
> **Under Docker, set the working directory** (`-w`) or `HHOSTED_PROJECT`: relative paths in your
> servers (`cwd`, `{projectDir}`, `dataEnvs`) resolve against it.

<a name="-ai-agents-scripts-and-tools"></a>

## 🤖 Built for AI agents

Run `npx home-hosted skills` to [teach local agents](docs/CLI.md#skills) to find panels, inspect services and diagnose failures. Any harness can use the CLI, HTTP API or MCP.

> Try asking “Which workspace owns port 4000? Check its logs and health without changing anything.”

**A skill grants no isolation.** Omitting `--scope` from local MCP enables every tool, including command execution. For restricted access, keep the owner shell and panel files out of reach and use a scoped account.

<details>
<summary><b>Inspect, preview and verify from the terminal</b></summary>

With the CLI installed globally, start with the services that need attention. Specify the workspace when names repeat.

```sh
hh status --attention --json
hh diagnose web -w media --json
hh edit web -w media --set port=6832 --dry-run --summary
```

Compare the saved and proposed values before asking for approval. On a CLI and panel that support guarded edits, repeat the approved edit with `--if-preview <previewId> --json` in place of the preview flags. If it no longer matches, review a fresh preview. Check `diagnose` again for pending restarts. Use the returned `changeId` to find the exact edit in `hh history ls --server web -w media`.

</details>

<details>
<summary><b>🔌 Connect Codex, Claude Code or another MCP client</b></summary>

For a read-only MCP connection, print the configuration for your client:

```bash
hh mcp --print-config --client codex --scope read,logs
hh mcp --print-config --client claude --scope read,logs
```

For restricted agents,
use [MCP over HTTPS](./docs/API.md#for-an-ai-agent) with a scoped account and keep the owner shell
and panel home out of reach. [Try the five-minute demo](./docs/CLI.md#try-mcp-on-a-throwaway-panel).

</details>

<details>
<summary><b>🔧 Use the API, TypeScript client or health endpoint</b></summary>

Scripts can use the [HTTP API](./docs/API.md) or [TypeScript client](./docs/API.md#the-typescript-client).
For uptime checks, `GET /healthz` needs no credential and returns `503` when a server needs attention.

</details>

<a name="-servers"></a>

## 🗂 Workspaces

A server is a command, its arguments and its environment. A job runs to completion. Workspaces let you reuse names like `web` across projects.

<details>
<summary><b>🗂 Workspaces and file locations</b></summary>

A workspace owns its servers, secrets, logs and settings; listener, auth, backups, TLS and UI stay
panel-wide. The first boot creates `default`. A server id is unique only inside its workspace. A
workspace id is lowercase letters, digits, `-` and `_`, at most 40 characters, and never a Windows
device name (`con`, `nul`, …).

Each workspace has its own **Overview**, **Servers**, **Logs** and **Settings** under `/w/<workspace>`;
**Global overview**, **Global settings** and **Reverse proxy** are panel-wide. Edits on the settings
and proxy pages apply on **Save** (a "Pending save" badge marks them; the proxy's engine buttons act at
once), and leaving with unsaved edits asks first. List fields take one entry per line.

| | |
| --- | --- |
| panel-wide — `$HHOSTED_HOME/.hh/` | `settings.json` (listener, auth, TLS, host vitals, backups, proxy), `workspaces.json`, `.control-secrets.json` (account and token hashes, 0600), `.shared-credential` (what local agents sign in with, 0600), `.tls/`, `.ui/`, `.backups/`, `.logs/`, `.proxy/` (the engine and its state), `run.json` (the live panel, 0600), `.alerts/` (which panel alerts are standing, and the last seen access settings), `agent-skills.json` (the `skills --dir` directories `up` keeps current), `update-check.json` (the opt-in update check's last answer), `parent-panel.json` (the home of the panel that runs this one as a server) |
| per workspace — `.hh/<id>/` | `settings.json` (server defaults, logs, notifications, DDNS), `servers.config.json`, `jobs.config.json`, `.secrets.json` (0600), `.logs/<id>.log`, `.logs/jobs/<id>.log`, `.state/` (`.state/usage/<date>.jsonl`: 7 days of CPU and memory) |

</details>

<details>
<summary><b>🧩 Server configuration</b></summary>

Add one with **➕ Add server** — presets for Node, Python, Jellyfin, Minecraft, Gitea, MongoDB, Docker
Compose and more fill the form — or write it into the workspace's `servers.config.json`:

```json
{
  "id": "blog",
  "command": "node",
  "args": ["server.js", "--host", "{host}", "--port", "{port}"],
  "cwd": "./apps/blog",
  "port": 8080,
  "bind": "local",
  "autostart": true,
  "dataEnvs": { "DATA_DIR": "{projectDir}/data/blog" }
}
```

- `command` is a **program, not a shell line** — `"node server.js"` looks for a program of that name.
- `port` turns on the readiness wait, health checks and port-conflict detection.
- `bind` is `local` (`127.0.0.1`), `lan` (`0.0.0.0`) or one of this machine's IPv4 addresses; the
  program reads it as `{host}`.
- `dataEnvs` sets an environment variable *and* marks that directory for backups.

For a secret, declare its name with `--secret-env DATABASE_URL` when adding the server, then run `hh secret set blog DATABASE_URL` to enter the value without echoing it.

**Every field, placeholder and port-conflict policy, plus Docker Compose and persistent entries:
[SERVERS.md](./docs/SERVERS.md).**

</details>

<details>
<summary><b>🗓 Jobs and scheduling</b></summary>

For a nightly library scan, create a job with a cron schedule. If a run fails, select the most recent failure even after a successful retry, or pass a specific run ID.

```bash
npx home-hosted job runs scan --json
npx home-hosted job log scan --run last-failed --json
```

[Job configuration and schedules](docs/JOBS.md) · [Notifications](docs/NOTIFICATIONS.md)

</details>

<details>
<summary><b>🌐 Networking and HTTPS</b></summary>

Use a separate hostname for each public service. Keep private tools behind [sign-in or network restrictions](docs/REVERSE_PROXY.md#who-may-open-an-app). To check the engine, run `npx home-hosted proxy status`. See the [HTTPS quick start](#-add-https).

</details>

<a name="-security"></a>
<a name="-backups"></a>

## 🔐 Security and recovery

**Treat an administrator account as shell access to this machine.** Set your own secret before enabling LAN access with `up --host lan`. **Backups can contain credentials.** Protect the archive and keep its password separately.

<details>
<summary><b>Authentication and permissions</b></summary>

**Safe out of the box.** The panel listens on `127.0.0.1` only, behind a secret generated on first
start, and refuses to listen anywhere else — or to be served through its own reverse proxy — until
you set your own.

Use a long, unique secret: one of fewer than 8 characters is accepted, but every sign-in is flagged as
weak until you replace it. Account scopes, recovery and secret storage:
**[SECURITY.md](./docs/SECURITY.md)**.

</details>

<details>
<summary><b>Backups and restoration</b></summary>

**Global settings → Backups** takes one `.zip` of the panel and the workspaces you pick — settings,
servers, secrets, declared data — plain or AES-256, on a schedule or by hand, and puts it back.

```bash
home-hosted backup create --all --confirm
home-hosted backup restore <name> --all --confirm
```

Both work with the panel **stopped**. A server's code and its `envFile` are not in the archive, and
`global:secrets` carries the old machine's accounts. Item ids, encryption, schedules and what not to
restore: **[BACKUPS.md](./docs/BACKUPS.md)**.

</details>

## 🎨 Bring your own UI (BYOU)

The panel serves whatever static site is in `$HHOSTED_HOME/.hh/.ui`. **Global settings → Interface**
takes a zip, `home-hosted ui-switch --asset noc-console` installs the NOC console from a release, and
`home-hosted ui-revert` brings back the stock UI if yours breaks.

An agent can build the one you actually want: point it at
**[UI_CREATION.md](./docs/UI_CREATION.md)**, which has a prompt to start from, the rules and a checklist.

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

## 🗂 Working on it

Building, testing and the dev server: [CONTRIBUTING.md](https://github.com/NamesMT/home-hosted/blob/main/CONTRIBUTING.md).

**Built on home-hosted:** [dsh-home-hosted](https://github.com/NamesMT/dsh-home-hosted) — server
management with boot autostart inside [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).
<sub>PRs to add yours are welcome.</sub>

<div align="center">

**MIT**

</div>
