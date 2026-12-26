# Servers

Every supervised process is one entry in a **workspace**'s `servers.config.json` —
`$HHOSTED_HOME/.hh/<workspace-id>/servers.config.json`, default `~/.home-hosted/.hh/default/…`.
Add it with **➕ Add server** in the panel, or write it by hand — the panel writes the same file.

<sub>A workspace owns its servers, secrets, logs and nanny state. Pick one in the header; its server
defaults and log retention are in **Workspace Settings**. Panel-wide things (listener, auth, TLS, host
vitals, backups, UI) are in **Global settings**.</sub>

```json
{
  "id": "myapp",
  "command": "node",
  "args": ["server.js"],
  "cwd": "./apps/myapp",
  "port": 8080,
  "autostart": true,
  "env": { "NODE_ENV": "production" },
  "health": { "mode": "http", "http": { "path": "/healthz" } }
}
```

Relative paths resolve against the directory you ran `home-hosted` from, so a project can keep its
servers and its state together. **A service manager starts you somewhere else:** systemd uses `/`
unless the unit sets `WorkingDirectory=`, and so does `docker run` without `-w` — every relative `cwd`,
`{projectDir}` and `dataEnvs` then points under `/`. Pin the base with `--project`, `$HHOSTED_PROJECT`,
or the unit's `WorkingDirectory=`.

A scheduled command is a [job](./JOBS.md), not a server: an entry carrying `kind` or `schedule` is
refused. To bring in a pm2 or compose setup, use `home-hosted import`
([CLI.md](./CLI.md#coming-from-pm2-or-compose)); what it cannot carry (pm2's `watch`, `cron_restart`,
cluster mode) is reported by name, and a compose stack becomes one entry.

## Field reference

| field | what it does |
| --- | --- |
| `id`, `label` | `id` is lowercase letters, digits, `-` and `_`, starting with a letter or digit, and unique within the workspace; `label` is the display name (defaults to the id) |
| `command`, `args`, `cwd` | what to run. **`command` is a program, not a command line** — it is spawned with no shell, so write `"command": "node", "args": ["server.js"]`, not `"node server.js"`. `cwd` defaults to `.`. [Placeholders](#placeholders) expand in `args`, `env`, `dataEnvs`, `backupPaths` and the hook args; `command`, `cwd` and `envFile` are literal, so `cwd: "~/app"` is not your home directory |
| `enabled` | `true` (default). `false` keeps the entry but refuses to start it, stops it if running, and leaves a disabled `persistent` entry unattached at boot |
| `autostart` | `false` (default). `true` starts it when the panel comes `up` |
| `onDemand` | `{ "idleMinutes": 15 }`: started by the first visit through the reverse proxy, stopped after that long without one — see [Starting on the first visit](#starting-on-the-first-visit) |
| `env`, `envFile`, `dataEnvs` | environment. `envFile` is a `KEY=value` file (relative to `cwd`) that keeps secrets out of the config; a BOM or UTF-16 from a Windows editor is fine. `dataEnvs` is `NAME: path` — exported to the process **and** backed up, so a data directory is declared once. Precedence, lowest first: `env` < `envFile` < `dataEnvs` < `secretEnv` |
| `secretEnv` | the **names** of secret variables; the values live in the workspace's `.secrets.json` (0600) — see [Secret environment](#secret-environment) |
| `port`, `bind` | `port` enables the readiness wait, health checks and the conflict preflight. With no port the entry reads `running` once its process exists, and a command that cannot start shows `crashed` with the reason. `bind` is `local` (`127.0.0.1`, default), `lan` (`0.0.0.0`) or one IPv4 address of this machine, exposed to the program as `{host}`. In the form, **Custom** suggests the machine's first non-internal IPv4; check it if you use a VPN |
| `onPortConflict` | `block` (default), `warn`, `follow`, `reclaim` or `kill` — see [A busy port](#a-busy-port) |
| `persistent` | `false` (default). Run it under its own nanny so it survives the panel — see [Persistent entries](#persistent-entries) |
| `health.enabled`, `health.mode` | on by default; `port` (TCP connect, default) or `http`. `intervalMs` 5000, `timeoutMs` 1500, `startTimeoutMs` 20000 (the readiness wait after spawn) |
| `health.http.*` | `path` (`/`), `method` (`GET` or `HEAD` — a `HEAD` has no body, so a body check is skipped with a warning), `expectStatus` (exact, 100–599) or `expectStatusBelow` (default 400), `expectBody` (a substring), `scheme` (`http` or `https` for a backend serving TLS itself) and `allowInvalidCert` (accept a self-signed certificate; off by default) |
| `health.unhealthyThreshold`, `health.forceRestartAfterMs` | failed probes in a row before the card warns (default 3), and how long unhealthy before a forced restart — default `0`, which **never** fires. Forced restarts are bounded by `restart.maxRetries`, after which the entry is stopped with the reason on its card. A start that never answers within `startTimeoutMs` counts as a full failed streak |
| `restart.*` | `enabled` (true), `maxRetries` (3), `baseDelayMs` (1000), `factor` (2), `maxDelayMs` (30000), `resetAfterMs` (60000: alive this long resets the counter). The spent budget is kept on disk, so a crash loop cannot outlast `maxRetries` by outliving the panel |
| `stop.*` | `signal` (`SIGTERM`, `SIGINT` or `SIGKILL`; default `SIGTERM`), `killGroup` (true), `graceMs` (5000, before SIGKILL), `killPortHolders` (false; sweep a leftover listener) |
| `dependsOn` | ids that must be healthy first. `stop-all`/`down` stop dependents before their dependencies; stopping **one** server does not cascade (the log names any dependent left running). In a cycle neither waits |
| `logBufferLines` | lines of live output kept in memory for the Logs page (50–100000, default 500). The file on disk is bounded by the workspace's `logs.maxBytes` / `logs.keep`; lowering `keep` deletes rotations above it |
| `resources.maxRssBytes` | restart when the process tree — or a compose stack's containers, summed — grows past this (`0`, the default, disables). It also acts on an adopted process |
| `bootstrap` | one command run before the first start (migrations, warmups): `command`, `args`, `env`, `timeoutMs` (120000), `runOnce` (true: once per `up`) |
| `deploy` | what "update this service" means — see [Deploying](#deploying) |
| `dump`, `load` | database hooks around a backup — see [Dumping a database for backups](#dumping-a-database-for-backups) |
| `backupPaths`, `backupIgnoreGenerated` | extra paths this entry owns, included in backups; the flag (on by default) skips `node_modules`, `dist`, `.next` and framework caches inside them. A symlink inside a declared path that leads outside it is not followed — declare the target instead |

### Secret environment

An `envFile` beside the code is **not** in a backup, so a move to a new machine silently loses it.
`secretEnv` puts the **names** in the config and the **values** in the workspace's `.secrets.json`
(0600), which a backup's secrets carry:

```json
{ "id": "app", "command": "node", "args": ["server.js"], "secretEnv": ["DATABASE_URL", "SESSION_KEY"] }
```

Set a value with `home-hosted secret set app DATABASE_URL` ([CLI.md](./CLI.md#secret-environment)) or
in the entry's config page. A name is `^[A-Za-z_][A-Za-z0-9_]*$` and may not repeat.

- The secret wins over every other layer for its variable.
- **Only declared names are passed**, so a removed entry's leftover values never reach a process.
- Values never appear in the config, a log, history or an error
  ([SECURITY.md](./SECURITY.md#a-servers-secret-environment-never-enters-its-config)).
- Changing `secretEnv` needs a restart; the view says so through `restartRequired`.
  A new **value** needs one too: `secret set` and the config page say so when they store it, but
  `restartRequired` does not track values.

### Placeholders

| placeholder | resolves to |
| --- | --- |
| `{id}` `{label}` | the entry's id, and its label (falling back to the id) |
| `{port}` | its configured port, empty when it has none |
| `{bind}` `{host}` `{displayHost}` | `local`/`lan`/an address; the address it binds (`127.0.0.1`, `0.0.0.0`); the address to *show* (`127.0.0.1`, the LAN IP) |
| `{lanIp}` | this machine's LAN address, or `127.0.0.1` |
| `{cwd}` | the entry's resolved working directory |
| `{projectDir}` | where you ran `home-hosted` (or `--project`) — `$HHOSTED_PROJECT` |
| `{dataRoot}` | the state directory — `$HHOSTED_HOME`, default `~/.home-hosted` |
| `{home}` | the current user's home directory |
| `{dumpDir}` | in `dump`/`load` only: the directory the backup carries |

An unknown placeholder stays visible rather than becoming empty, and `${VAR}` reads from the panel's
environment (including `envFile`). The log and the event history record arguments as written here, with
`${VAR}` unfilled. Every process also gets `HHOSTED_SERVER_ID`,
`HHOSTED_CONTROL_PORT` and `HHOSTED_PANEL_HOME`, so a service knows which entry it is, how to reach the
panel, and which state directory that panel uses.

### Dumping a database for backups

Copying a running database's data directory gives a torn copy. Declare `dump` and `load` so the engine
writes the backup itself:

```json
{
  "id": "blog-db",
  "command": "docker",
  "args": ["compose", "up", "mongo"],
  "dump": { "command": "mongodump", "args": ["--db=blog", "--archive={dumpDir}/db.archive"] },
  "load": { "command": "mongorestore", "args": ["--archive={dumpDir}/db.archive", "--drop"] }
}
```

`{dumpDir}` is created by the panel and carried by the archive; both hooks see the same path. Each hook
is one program plus `args` (never a shell string), with optional `env` and `timeoutMs` (default 10
minutes).

- **A failed `dump` refuses the backup** — an archive that looks complete is worse than none.
- `load` runs after the files are restored, once the entry answers on its port. An entry with no port
  waits `waitMs` (default 2 s) instead — raise it for a slow database.

| engine | `dump` | `load` |
| --- | --- | --- |
| MongoDB | `mongodump --db=DB --archive={dumpDir}/db.archive` | `mongorestore --archive={dumpDir}/db.archive --drop` |
| PostgreSQL | `pg_dump -Fc -d DB -f {dumpDir}/db.dump` | `pg_restore -d DB --clean --if-exists {dumpDir}/db.dump` |
| MySQL | `mysqldump --single-transaction --result-file={dumpDir}/db.sql DB` | no file flag, so `command: "bash"`, `args: ["-c", "mysql DB < {dumpDir}/db.sql"]` |
| Redis | `redis-cli --rdb {dumpDir}/dump.rdb` | `command: "cp"`, `args: ["{dumpDir}/dump.rdb", "<dir>/dump.rdb"]`, with Redis stopped |
| SQLite | `sqlite3 {dbPath} ".backup '{dumpDir}/db.sqlite'"` | `cp {dumpDir}/db.sqlite {dbPath}` |

For Redis and SQLite a plain file copy with the server stopped is usually simpler; the hooks earn their
place for a database you cannot stop.

### The "open server" link

An entry with a `port` gets a link in the UI. For a `lan` entry the link uses **the hostname you are
reading the panel at**, so `http://box.example:4999` links to `http://box.example:4991` rather than an
unreachable LAN address. The port and the `http` scheme are always the entry's own. A `local` or
specific-IP entry keeps its reported address.

## Presets

The add-server panel offers a gallery — Minecraft, Jellyfin, a Node app, a Python file server, Gitea,
MongoDB, Docker Compose, a chat bot. A preset only **fills the form**. Two things to check:

- **The port is what the panel probes, not always what the program binds.** Node, Python, Gitea and
  MongoDB take the form's port (`{port}`). Minecraft reads `server.properties`, Jellyfin reads
  `network.xml`, and a compose stack publishes what its file says — set the port to what the program
  actually uses. The bot has no port, so no probe.
- **The working directory matters.** Python's `http.server` serves it; Minecraft needs the folder
  holding `server.jar`.

## Deploying

A `deploy` block is an ordered list of steps, run in the entry's working directory with its
environment (but [not its secrets](#secrets-and-deploy-steps)), then a restart:

```json
{
  "id": "web",
  "command": "node",
  "args": ["server.js"],
  "deploy": {
    "steps": [
      { "command": "git", "args": ["pull"] },
      { "command": "pnpm", "args": ["install"] },
      { "command": "pnpm", "args": ["build"] }
    ],
    "restart": true
  }
}
```

Declare the steps from a shell with `home-hosted add` or `edit` and one
[`--deploy-step`](./CLI.md#declaring-servers) per step.

Run it with `home-hosted deploy <id>`, **Deploy** on the card, or `POST /api/servers/:id/deploy`. All
three wait for the steps and for the restart to begin. Only the command goes on to wait until the server
is [healthy](./CLI.md#deploying).

- **A failed step stops the sequence** and **leaves the running process alone** — the card says it is
  still the previous version, and the failure is recorded and notified like a crash.
- **One at a time.** A second call answers `409 DEPLOY_RUNNING`. Stopping the server cancels a deploy
  (the step's process group is killed).
- A step's `cwd` resolves against the entry's own. Its `timeoutMs` (default 5 minutes) kills a hung
  step. `restart` defaults to `true`, and starts the server again if it crashed during the deploy. One
  that was stopped or had given up before the deploy stays down.
- **The restart is separate from the steps.** If it is refused, or the new process crashes, the deploy
  still counts as done in the history: the steps ran, and the crash gets its own event and notification.
  With [`undo` steps](#undoing-a-bad-deploy) it does not.

The editor shows one step per line (`command arg "an arg with spaces"`) and keeps each line's `cwd` and
`timeoutMs` by its position.

### Deploying on a push

A Git host can start the deploy: GitHub, Gitea, Forgejo, Gogs or GitLab.

```bash
home-hosted deploy-hook web --create     # prints the address and, once, the secret
home-hosted deploy-hook web              # is it set up?
home-hosted deploy-hook web --off
```

Paste both into the repository's webhook settings, for **push** events (GitLab calls the secret a *secret
token*). Or use **Deploy on push** in the server's config page. The Git host must be able to reach the panel:
through [a route of its reverse proxy](./REVERSE_PROXY.md), or directly when it runs on your network.

- **Only a push to the default branch deploys.** `"hookBranch": "release"` in `deploy` names another. Tags,
  deleted branches and other events are answered and ignored; the server's log says why.
- **The steps decide what is fetched**, so the first one is usually `git pull`. The webhook passes nothing on.
- **A push during a deploy gets one more deploy after it**, however many arrive.
- The host is answered at once with `202`. How it went is in the server's activity, its log, and the usual
  failure notification.
- The secret can start this one deploy and nothing else. It is kept in the workspace secrets file, so a backup
  carries it. Removing the server ends its webhook.

From a script, sign the body the way GitHub does:

```bash
body='{}'
sign=$(printf %s "$body" | openssl dgst -sha256 -hmac "$HOOK_SECRET" | sed 's/.* //')
curl -d "$body" -H 'Content-Type: application/json' -H "X-Hub-Signature-256: sha256=$sign" https://panel.example.com/_hook/deploy/default/web
```

### Undoing a bad deploy

Give the entry `undo` steps, and a deploy that goes wrong takes itself back:

```json
{
  "deploy": {
    "steps": [
      { "command": "git", "args": ["pull", "--ff-only"] },
      { "command": "pnpm", "args": ["install"] }
    ],
    "undo": [
      { "command": "git", "args": ["reset", "--hard", "{previousCommit}"] },
      { "command": "pnpm", "args": ["install"] }
    ]
  }
}
```

- **When they run:** a step failed, or the restarted server crashed, was refused or did not get
  [healthy](./CLI.md#deploying) in time. After a failed step the server is
  restarted only if the old process went down meanwhile, even if the panel already started it again. After a bad restart it always is, from what the undo
  steps brought back.
- **When not:** a person stopped the server meanwhile. With `restart` off, or a server that was not up, nothing
  is restarted, so only a failed step is undone. An undo step that fails ends the undo, and nothing is tried twice.
- A command that exits and leaves another process serving counts as crashed, so such a server is always undone.
- The panel holds back a health restart of this server until the deploy is over.
- **`{previousCommit}`** is the Git commit checked out in the entry's directory before the first step, usable
  in any step's `args`. When Git names none, nothing is deployed.
- **`git reset --hard` throws away uncommitted changes** in that directory, and undoing cannot take back a
  database migration. Write the steps for what your deploy really changes.
- The deploy counts as failed in the history and the notification, which say how the undo went. The API
  answers `409 DEPLOY_UNHEALTHY`, and only once that is known, so the call takes longer than without `undo`,
  also for `home-hosted deploy --no-wait`.

The editor has a box for them. From a shell: `home-hosted edit web --set 'deploy.undo=[{"command":"git","args":["reset","--hard","{previousCommit}"]}]'`.

### When a step fails

Whoever ran the deploy sees the step's number, its command, how it ended and **its own last lines**: at
most 15, each cut at 400 characters, 4 KiB in all. The whole output is in the server's log.

<details>
<summary>Who gets the lines, and what is masked</summary>

- Only the answer to that one deploy carries them: in the CLI, on the card, from the API and from the MCP
  tool. They are never in a notification, the history, the live state, the metrics or the audit log. With
  `?wait=false` nobody gets them.
- Terminal control sequences are removed, and of a line redrawn with `\r` (a progress bar) only the last
  state is kept.
- These values appear as `***`, whether or not the step got them: the server's stored secrets, and any
  variable whose name looks like a secret (`*_TOKEN`, `*_PASSWORD`, …) or is in `secretEnv`, from the
  entry's `env`, its `envFile` or the environment the panel (or, with the panel down, the command) was
  started in.
- **The mask is a safety net, not a guarantee.** It finds only the exact value. It misses one that is
  encoded, escaped, or split over lines, one shorter than 6 characters, and any secret the panel does not
  know, such as one a step reads from another file or a variable with an ordinary name. **The server's log is
  not masked.**

</details>

### Secrets and deploy steps

**A step does not get the entry's `secretEnv` values**, so an install script cannot read them from its
environment. When a step needs one, name it in `deploy.secretEnv`:

```json
{
  "id": "web",
  "command": "node",
  "secretEnv": ["DATABASE_URL", "NPM_TOKEN"],
  "deploy": { "steps": [{ "command": "pnpm", "args": ["install"] }], "secretEnv": ["NPM_TOKEN"] }
}
```

The deploy log names what was withheld, never a value: `the steps run without DATABASE_URL`. A name must
also be in the entry's own `secretEnv`; anything else is refused on save. A `PATCH` replaces `deploy` as a
whole, but one that leaves `deploy.secretEnv` or `deploy.undo` out keeps the stored list; send `[]` to clear it.

<details>
<summary>What is withheld, and what is not</summary>

- A withheld **name** is absent from the step, wherever its value would have come from: the secret store,
  `env`, `envFile`, or the environment the panel was started in. A `${NAME}` in another variable stays as
  written.
- **The rest of `envFile` still reaches the steps**, because a build often depends on it. Move a value that
  only the server needs into `secretEnv`, or list its name there: a listed name is withheld even when
  `envFile` holds the value.
- `bootstrap` and backup hooks never got `secretEnv`, and still do not.
- **This is not a sandbox.** A step runs as the panel's user and can read any file that user can,
  including `envFile` and the workspace's `.secrets.json`. It keeps secrets out of a build's
  environment, not away from code written to look for them.

</details>

## `PATH`, and the program an entry runs

`command` resolves against the environment the **panel** was started with. Under systemd, a container
or a `sudo` that reset the environment, that `PATH` is often shorter than your shell's, and every entry
fails with:

```text
`node` was not found — is it installed, and is it on PATH for the user running the panel?
```

Fixes, best first: use an **absolute path** in `command` (`/usr/bin/node`); set `PATH` in the entry's
`env`; or fix the unit/container (`Environment=PATH=…`, `ENV PATH=…`) when everything fails.

## A busy port

A preflight runs before every start, so two servers cannot silently fight over one port. Over the API,
`portState` reads `unknown` from the moment a process exits until the next probe.

| `onPortConflict` | when something already listens |
| --- | --- |
| `block` *(default)* | the entry goes to **conflict** (`port 4000 is already in use (pid 4242)`) and does not start |
| `warn` | it starts anyway |
| `follow` | adopts a **detached restart of this same entry**; anything else blocks |
| `reclaim` | stops such a restart and starts a supervised process of its own; anything else blocks |
| `kill` | stops **whatever holds the port**, then starts — see [The `kill` policy](#the-kill-policy) |

**A port held by a server this panel supervises is never adopted or killed**, in any workspace. The
refusal names the workspace and entry to stop:

```text
port 7021 is held by pid 2505354, which this panel supervises on media-box/photos —
stop that server instead
```

The same rule applies to the card's **Kill what holds port N** button (**Free port** in the NOC
console), `free-port` and `stop.killPortHolders`.

### Docker and compose

A compose stack is one entry: `command: docker`, `args: ["compose","up"]`, `cwd` the directory holding
`compose.yml`, and `port` the published port (that is the health probe). The foreground form streams
every container's log, and a stop takes the stack down.

```json
{ "id": "blog", "command": "docker", "args": ["compose", "up"], "cwd": "./blog", "port": 8080 }
```

- **Drop `-d`.** `docker compose up -d` exits at once, leaving nothing to supervise.
- **Stop and `down` end the containers**, then list them again: one still up makes the entry report a
  **conflict** naming it. Containers are attributed by compose's labels (the project, else the compose
  file), so another stack is never touched.
- **A stack already up** at boot (`restart: unless-stopped`, a manual `up -d`) cannot be adopted. Under
  `block` the page names the container and leaves it; `warn` starts the entry so the panel supervises
  it from then on.
- **CPU and RSS are the containers', summed**, via `docker stats`, and `resources.maxRssBytes` acts on
  that — only when `command` is docker (`compose` or `docker-compose`). With docker unreachable the
  wrapper's reading is used; no reading shows as absent, never `0`.
- **A published port** belongs to a root-owned `docker-proxy`, so the panel asks docker and names the
  container. `free-port` and `kill` stop that container through docker.

From a shell: `home-hosted free-port <id>`, or `start <id> --free-port`; over HTTP,
`POST /api/servers/:id/free-port?workspace=<id>`.

### When a program restarts itself

Some programs restart by launching a detached successor and exiting (a self-update, a re-exec on
config change). Every process gets `HHOSTED_SERVER_ID`, which a successor inherits, so the preflight
can tell it from a stranger (read from `/proc` on Linux, `ps -E` on macOS). **Windows cannot read
another process's environment**, so there — and as a fallback elsewhere — a holder is the successor
when its image and its arguments both match the entry's own, literally.

| policy | what it does | trade-off |
| --- | --- | --- |
| `follow` | adopts the successor: pid, health probe, CPU/RSS, stop, and a fresh start when it exits | keeps what the program set up, but its **output is not captured** |
| `reclaim` | stops the successor and starts a supervised process | full logs and stop semantics, at the cost of one restart |

Both show the entry as **detached** while adopted. These still block rather than being identified:

- more than one matching holder (the pids are named);
- a successor under a **different image**, or one that rewrites its arguments;
- on macOS, an argument containing a space (`ps` joins argv with spaces);
- on Windows, an `npm`/`pnpm` **`.cmd` shim** (the port holder is `node.exe`), or a `CommandLine`
  PowerShell cannot read.

`kill` covers those. When the holder is your own restart under another policy, the message says so:

```text
port 4374 is already in use (pid 912) — pid 912 is a detached restart of this entry:
set onPortConflict to "follow" to adopt it, "reclaim" to replace it with a supervised process,
or "kill" to stop whatever holds the port
```

### An entry with no port that outlived the panel

With no port there is nothing to preflight, so every spawn also records the child's pid and start
time, checked before the next spawn:

- alive, born when the record says, and carrying `HHOSTED_SERVER_ID` → adopted;
- **gone** → the run is reported as ended (at boot, as a crash with the reason), then the start
  proceeds;
- alive but its identity cannot be confirmed → refused with the pid named, rather than duplicated.
  Stop that pid, or use `persistent: true`.

### The `kill` policy

1. SIGTERM every listener on the port, escalating to SIGKILL after `stop.graceMs`.
2. Wait for the port to be free, then start.
3. If it is still held, go to **conflict** with the pids it tried — no retry loop.

It is the one policy that stops a **stranger**, so the log names each pid. It never touches the panel
or a process the panel supervises. To look at a leftover first, run `home-hosted ls --port <n>`.

## Persistent entries

`"persistent": true` keeps the entry running whatever happens to the panel — `down`, a restart, or a
kill. It is off by default and set per entry.

The panel runs the entry under a **nanny** (the same CLI in a hidden mode) that owns its pipes and
writes its log. The panel reattaches to the nanny on the next boot through
`.hh/<workspace>/.state/<id>.json`.

- **`down`, `restart` and `stop-all` leave it running** and say so. An explicit **Stop**, or removing or
  disabling the entry, ends it. The panel's **Stop all** asks (**Ignore** / **With persistent**);
  the API takes `POST /api/servers/stop-all?withPersistent=true`.
- **`down --with-persistent` / `restart --with-persistent` stop them too**, through the panel when it
  is up, or by signalling each nanny from its state file when it is not. `restart --with-persistent`
  starts them again afterwards, `autostart: false` included.
- **It is reattached, not restarted** — even with `--no-autostart`.
- **Logs keep flowing** while the panel is down. A log file is always written for it, even with
  `logs.persist: false` (the Logs page still hides it). A quiet log nobody is watching is read every one
  to two seconds, so its next line can show up that late.
- **A crash while the panel is away is reported, not restarted**: it shows **crashed** on the next boot
  with the exit code explained (`code 137 (SIGKILL — which the kernel sends when memory runs out)`).
- **`onPortConflict` applies only when the state file is gone.** A program that restarts itself wants
  `reclaim`, not `follow`: the nanny exits with its child, so `follow` would adopt a successor with no
  log capture.
- **A nanny the panel cannot verify, or an application that outlived its nanny, shows a conflict**
  rather than starting a duplicate. Check the reported process before retrying; other entries still
  start.
- **CPU, RSS and process counts** are shown for the application and its nanny separately. The total, and
  `resources.maxRssBytes`, include both (a compose stack is measured by its containers).

<details>
<summary>How a nanny is verified, and downgrading the panel</summary>

A nanny writes its state file on startup and exit only, and listens on a random `127.0.0.1` port that
accepts no commands. To verify one, the panel checks the process and asks it to sign a fresh challenge
tied to the state file and both process ids.

**Before downgrading to an older panel**, stop the reverse proxy and run
`home-hosted down --with-persistent` with the current CLI: an older panel expects a heartbeat and would
mistake a quiet nanny for a stopped one.

</details>

### What still ends one

- **systemd** with the default `KillMode=control-group` kills the whole cgroup, nanny included. Use
  `KillMode=process` to let the panel decide.
- **A container** stops everything in it, so persistence lasts as long as the container.

`down` forces the panel only after the slowest configured stop has had its time (between 20 s and 10
minutes), and even then ends only the panel's own pid — so a persistent entry survives that too.

## Starting on the first visit

An app you open now and then need not run all day. With `onDemand` and a [proxy route](./REVERSE_PROXY.md) to it, the
first visit starts it, and it stops after `idleMinutes` without another (default 15, up to a week; `0` never stops it):

```bash
home-hosted edit wiki --set 'onDemand={"idleMinutes":30}'
home-hosted edit wiki --set onDemand=null                  # only a person starts it again
```

The visitor sees a "Starting" page that opens the app once it answers. A program gets `503` with `Retry-After`.

- **Only visits through the proxy count.** Someone using the app's own port neither wakes it nor keeps it running. An
  open connection (a WebSocket, a long download) does keep it running.
- **Work it does with nobody visiting ends with it**: a feed reader that fetches at night belongs on `autostart`.
- **Search engines and scanners visit public names too.** Ask for a [sign-in](./REVERSE_PROXY.md#who-may-open-an-app)
  and only people who passed it wake the app.
- **Visits are counted per hostname**: two such servers at different paths of one hostname keep each other awake.
- **Stopping it by hand lasts until the next visit.** Set `enabled` to `false` to keep it off.
- It is not stopped during a deploy, while a running server lists it in `dependsOn`, or while the proxy is off.
- The panel has to be up to start it. While the panel is down, a sleeping app answers `502`.

## Orphaned processes

**Any supervised server outlives the panel being killed.** The child runs in its own process group and
writes its output to files it holds open, so nothing breaks when the panel dies. The panel keeps a
handle per entry (`.hh/<workspace>/.state/<id>.run.json`) and **adopts** the child on the next boot.
What `persistent` adds is surviving the panel's *deliberate* stops.

An **orphan** is a process whose entry was **renamed or removed while the panel was not running**: it
keeps running and holding its port with nothing to own it. (Edit the config while the panel is up and
it stops the old entry itself.) **Servers** shows a warning naming each orphan's id, pid and start time,
with a **Stop it** button. There is no automatic kill.

## Where a server's output goes

When an entry crashes or is backing off, its card and detail page quote the last lines the failed run
wrote to stderr under the crash summary, with a link to the full output.

Two files per entry, `.hh/<workspace>/.state/<id>.out` and `<id>.err`. The child writes them; the panel
reads them back into the log, the Logs page and SSE. They are **transport, not history**: not served,
not counted by `logs.keep`, not backed up, and deleted with the entry. The file to keep is
`.logs/<id>.log`. A `persistent` entry skips them — its nanny writes the log directly.

### A server that outruns the reader

The panel reads up to 256 KiB per stream four times a second (about 1 MB/s), and empties a file once it
has reached 8 MB and been fully read. A server that sustains more than that falls behind; past an 8 MB
backlog the oldest unread whole lines are dropped, with a line in the entry's log:
`the server wrote faster than the panel could read it — N KiB of its output was dropped`. A home
service seeing that is usually stuck in a log loop.

## CPU and memory history

The panel keeps **7 days** of each server's CPU and memory, so a slow leak, or what happened before a
crash, can be read afterwards: the chart on a server's page, [`usage <id>`](./CLI.md#logs-and-usage),
`GET /api/servers/:id/usage`, or the MCP tool `server_usage`.

- One entry per 5 minutes: average and peak CPU, peak memory. CPU is percent of one core, summed over
  the server's processes (containers, for Compose).
- A time with no reading (stopped, or the panel down) is a gap, never zero.
- Files are `.hh/<workspace>/.state/usage/<UTC date>.jsonl`, about 20 KB per server per day. Backups
  do not include them.
- Removing a server ends its history, while the panel is down too: a new one with the same id starts empty.
- A panel that is killed loses at most the last minute.

## Editing fields

A save from the panel is validated, atomic, and sends only the fields you changed. A cleared number box
keeps its value rather than becoming `0`. If the entry changed elsewhere while you were editing, the
page keeps your edits and saves only them.

Hand edits to the file (an editor, `git checkout`, config management) are picked up within a couple of
seconds:

- **A changed definition** takes effect on that entry's next start; a running process is not restarted.
- **An added entry** appears, but nothing starts it until the next `up` (if `autostart`) — the same
  for the panel, the API and `home-hosted add` ([CLI.md](./CLI.md#declaring-servers)). A duplicate id
  is refused (`409 SERVER_EXISTS`). **A removed entry** is stopped and forgotten.
- **A file that does not parse or fails the schema** is reported with its path, and the running config
  is kept until you fix it.
- **A lowered `logs.keep`** deletes rotations above it, as it would from the panel.
- **The panel-wide `.hh/settings.json`** is watched too. A new `control.host` or `port` waits for a
  restart; a revision that does not parse, or would newly expose the panel without a secret, is
  logged and not applied.

A panel save never overwrites an edit it has not read: if the file changed on disk, the save is refused
(`409 CONFIG_CHANGED_ON_DISK`), the panel reloads, and you save again. While the file is unusable,
every save is refused the same way. A UTF-8 BOM or UTF-16LE (common from Windows tools) is read fine.

## CPU temperature where the OS exposes none

The Host vitals tile reads **n/a** when the machine offers no sensor — typical on WSL2 (no
`thermal_zone*`, empty `/sys/class/hwmon`), macOS and plain Windows.

If your hardware has a sensor, give the panel a command that prints it: **Global settings → Host vitals →
Temperature command** (`host.tempCommand` in `settings.json`). It runs on every sample and takes the
first plausible °C number from stdout; empty uses the built-in probe, which you should keep wherever it
works. `tempCommandTimeoutMs` (default 5000) kills a helper that hangs.

### WSL2

The Windows host can read the sensor through
[LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor):

```bash
home-hosted setup-temp --wsl
```

It writes a PowerShell helper, offers the ~6 MB download, and points `host.tempCommand` at the helper
only once it answers. **Global settings → Host vitals** has the same button on WSL.

| flag | what it does |
| --- | --- |
| *(none)* | reports whether a source is set, and lists the options |
| `--wsl` | writes the helper and offers the download |
| `--wsl --download` / `--wsl --no-download` | install without asking / never install (either without `--wsl` is refused) |
| `--clear` | stop using it, and delete the helper when this home's command runs it (refused beside the others) |

- It installs into `%ProgramData%\home-hosted`, which may ask for elevation.
- **The panel must run elevated (Administrator) for CPU temperature**: otherwise the sensor reads `0`,
  which the panel reports as "LibreHardwareMonitor needs administrator rights".
- Each sample costs a few hundred milliseconds, so raise `host.intervalMs` to 15–30 s.
- A helper left by an earlier setup under another Windows account may be undeletable from WSL; the
  error names the elevated `Remove-Item` command to run.
