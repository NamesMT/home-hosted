# Servers

A server is one entry in its **workspace**'s `$HHOSTED_HOME/.hh/<workspace>/servers.config.json` (default
`~/.home-hosted/.hh/default/…`). Add one with **➕ Add server**, [`home-hosted add`](./CLI.md#declaring-servers),
`POST /api/servers` or by editing the file.

| To | Read |
| --- | --- |
| look up a field | [Field reference](#field-reference) |
| change an entry, and know whether it needs a restart | [Changing a server](#changing-a-server) |
| pass a secret | [Secret environment](#secret-environment) |
| update an app | [Deploying](#deploying) |
| fix `port … is already in use` | [A busy port](#a-busy-port) |
| fix `… was not found` | [`PATH`](#path-and-the-program-an-entry-runs) |
| keep a server up while the panel restarts | [Persistent entries](#persistent-entries) |
| start an app only when someone visits it | [Starting on the first visit](#starting-on-the-first-visit) |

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

- **Relative paths** resolve against the project directory: where `home-hosted` was started, or `--project` /
  `$HHOSTED_PROJECT`. systemd starts it in `/` unless the unit sets `WorkingDirectory=`; so does `docker run`
  without `-w`.
- **A scheduled command is a [job](./JOBS.md).** An entry with `kind` or `schedule` is refused.
- **From pm2 or compose:** [`home-hosted import`](./CLI.md#coming-from-pm2-or-compose).
- Server defaults and log retention are per workspace, in **Workspace Settings**.

## Field reference

Only `id` and `command` are required. An omitted field takes the workspace's default.

**What to run**

| field | default | what it does |
| --- | --- | --- |
| `id` | | lowercase letters, digits, `-` and `_`, starting with a letter or digit; unique in its workspace |
| `label` | the id | the name shown |
| `command` | | **one program, not a command line**: `"command": "node", "args": ["server.js"]`. No shell runs it |
| `args` | `[]` | its arguments; [placeholders](#placeholders) expand |
| `cwd` | `.` | working directory, taken literally: `~` does not expand |
| `enabled` | `true` | `false` stops it and refuses every start |
| `autostart` | `false` | start it when the panel comes `up` |
| `onDemand` | | `{ "idleMinutes": 15 }`: [start it on the first visit](#starting-on-the-first-visit) |
| `persistent` | `false` | [keep it running without the panel](#persistent-entries) |
| `dependsOn` | `[]` | ids that must be healthy first |
| `bootstrap` | | one command before the first start: `command`, `args`, `env`, `timeoutMs` (120000), `runOnce` (`true`: once per `up`) |
| `deploy` | | [how to update it](#deploying) |

**Environment.** Later wins: `env` < `envFile` < `dataEnvs` < `secretEnv`.

| field | what it does |
| --- | --- |
| `env` | `NAME: value`; placeholders expand |
| `envFile` | a `KEY=value` file, relative to `cwd`; path taken literally. UTF-8 with a BOM and UTF-16 are read. Not in a backup |
| `dataEnvs` | `NAME: path`: passed to the process **and** backed up |
| `secretEnv` | **names** of secret variables; [values are stored apart](#secret-environment) |

**Port and health**

| field | default | what it does |
| --- | --- | --- |
| `port` | none | enables the readiness wait, health checks and the port check. Without one, the entry is `running` once its process exists |
| `bind` | `local` | `local` (`127.0.0.1`), `lan` (`0.0.0.0`) or one IPv4 address of this machine. The program gets it only if you pass `{host}` |
| `onPortConflict` | `block` | `block`, `warn`, `follow`, `reclaim`, `kill`: [a busy port](#a-busy-port) |
| `health.enabled` | `true` | |
| `health.mode` | `port` | `port` (TCP connect) or `http` |
| `health.intervalMs`, `timeoutMs` | 5000, 1500 | between probes, and for one probe |
| `health.startTimeoutMs` | 20000 | how long a start may take. Not answering in time counts as a full failed streak |
| `health.unhealthyThreshold` | 3 | failed probes in a row before it is unhealthy |
| `health.forceRestartAfterMs` | 0 | restart after this long unhealthy; `0` never. Bounded by `restart.maxRetries` |
| `health.http.path`, `method` | `/`, `GET` | `HEAD` skips `expectBody`, with a warning |
| `health.http.expectStatus` | | one exact status, 100–599 |
| `health.http.expectStatusBelow` | 400 | any status below this |
| `health.http.expectBody` | | text the body must contain |
| `health.http.scheme`, `allowInvalidCert` | `http`, `false` | `https` for a backend that serves TLS; accept a self-signed certificate |

**Restart, stop, limits and logs**

| field | default | what it does |
| --- | --- | --- |
| `restart.enabled` | `true` | restart it after a crash |
| `restart.maxRetries` | 3 | then it stays down with the reason. The count survives a panel restart |
| `restart.baseDelayMs`, `factor`, `maxDelayMs` | 1000, 2, 30000 | the growing wait between tries |
| `restart.resetAfterMs` | 60000 | alive this long resets the count |
| `stop.signal` | `SIGTERM` | or `SIGINT`, `SIGKILL` |
| `stop.graceMs` | 5000 | then `SIGKILL` |
| `stop.killGroup` | `true` | signal the whole process group |
| `stop.killPortHolders` | `false` | also stop a listener left on its port |
| `resources.maxRssBytes` | 0 | restart when its process tree, or a compose stack's containers together, use more; `0` is off |
| `logBufferLines` | 500 | lines kept in memory, 50–100000. The file is bounded by the workspace's `logs.maxBytes` and `logs.keep` |

**Backups**

| field | default | what it does |
| --- | --- | --- |
| `backupPaths` | `[]` | extra paths to back up. A symlink leading outside a listed path is not followed: list its target |
| `backupIgnoreGenerated` | `true` | skip `node_modules`, `dist`, `.next` and framework caches in them |
| `dump`, `load` | | [database hooks around a backup](#dumping-a-database-for-backups) |

**Dependencies.** Starting an entry starts what it depends on. `stop-all` and `down` stop dependents first.
Stopping one server does not stop its dependents; the log names those still running. In a cycle, neither waits.

### Secret environment

`secretEnv` puts the names in the config; the values live in the workspace's `.secrets.json` (0600) and are
carried by a backup's secrets.

```json
{ "id": "app", "command": "node", "args": ["server.js"], "secretEnv": ["DATABASE_URL", "SESSION_KEY"] }
```

Set a value with `home-hosted secret set app DATABASE_URL` ([CLI.md](./CLI.md#secret-environment)) or in the
entry's config page.

- A name matches `^[A-Za-z_][A-Za-z0-9_]*$` and may not repeat.
- Only declared names are passed to the process.
- Values never appear in the config, a log the panel writes, history or an error
  ([SECURITY.md](./SECURITY.md#a-servers-secret-environment-never-enters-its-config)).
- **A new value needs a restart.** `restartRequired` tracks the names, not the values.

### Placeholders

They expand in `args`, `env`, `dataEnvs`, `backupPaths` and hook `args`; not in `command`, `cwd` or `envFile`.

| placeholder | resolves to |
| --- | --- |
| `{id}` `{label}` | the entry's id and label |
| `{port}` | its port, empty when it has none |
| `{bind}` | `local`, `lan` or the address, as configured |
| `{host}` | the address to bind: `127.0.0.1`, `0.0.0.0` or the one set |
| `{displayHost}` | the address to show: `127.0.0.1` or the LAN address |
| `{lanIp}` | this machine's LAN address, or `127.0.0.1` |
| `{cwd}` | the entry's resolved working directory |
| `{projectDir}` | the project directory |
| `{dataRoot}` | the state directory, `$HHOSTED_HOME` |
| `{home}` | the current user's home directory |
| `{dumpDir}` | in `dump` and `load` only: the directory the backup carries |

- `${VAR}` reads the panel's environment and `envFile`. An unknown placeholder is left as written.
- Logs and history record arguments with `${VAR}` unfilled.
- Every process also gets `HHOSTED_SERVER_ID`, `HHOSTED_CONTROL_PORT`, `HHOSTED_PANEL_HOME`,
  `HHOSTED_PANEL_WORKSPACE` and `HHOSTED_ENTRY_PORT` (empty for an entry without a port).

### Dumping a database for backups

A copy of a running database's files is torn. Let its own tool write the backup:

```json
{
  "id": "blog-db",
  "command": "docker",
  "args": ["compose", "up", "mongo"],
  "dump": { "command": "mongodump", "args": ["--db=blog", "--archive={dumpDir}/db.archive"] },
  "load": { "command": "mongorestore", "args": ["--archive={dumpDir}/db.archive", "--drop"] }
}
```

- Each hook is one program with `args`, and optional `env` and `timeoutMs` (default 10 minutes).
- The panel creates `{dumpDir}`, and the archive carries it. Both hooks see the same path.
- **A failed `dump` refuses the backup.**
- `load` runs after the files are restored, once the entry answers on its port. An entry with no port waits
  `waitMs` (default 2 s).

| engine | `dump` | `load` |
| --- | --- | --- |
| MongoDB | `mongodump --db=DB --archive={dumpDir}/db.archive` | `mongorestore --archive={dumpDir}/db.archive --drop` |
| PostgreSQL | `pg_dump -Fc -d DB -f {dumpDir}/db.dump` | `pg_restore -d DB --clean --if-exists {dumpDir}/db.dump` |
| MySQL | `mysqldump --single-transaction --result-file={dumpDir}/db.sql DB` | `command: "bash"`, `args: ["-c", "mysql DB < {dumpDir}/db.sql"]` |
| Redis | `redis-cli --rdb {dumpDir}/dump.rdb` | `command: "cp"`, `args: ["{dumpDir}/dump.rdb", "<dir>/dump.rdb"]`, with Redis stopped |
| SQLite | `sqlite3 {dbPath} ".backup '{dumpDir}/db.sqlite'"` | `cp {dumpDir}/db.sqlite {dbPath}` |

If you can stop Redis or SQLite for the backup, a plain file copy is simpler.

### The "open server" link

An entry with a `port` gets a link. For `bind: lan` it uses the hostname you opened the panel at, so
`http://box.example:4999` links to `http://box.example:4991`. The scheme is always `http`.

## Changing a server

| From | How |
| --- | --- |
| the panel | the server's config page |
| a shell | `home-hosted edit <id> --set key=value` ([CLI.md](./CLI.md#declaring-servers)) |
| the API | `PATCH /api/servers/<id>?workspace=<id>` with only the fields to change |
| an MCP client | `update_server` |
| the file | edit `servers.config.json`; it is read within a couple of seconds |

**A change is saved at once and never restarts a running server.** Whether you need to:

| fields | take effect |
| --- | --- |
| `command`, `args`, `cwd`, `env`, `envFile`, `secretEnv`, `dataEnvs`, `port`, `bind`, `persistent`, `stop` | on the next start: restart the server when the view says `restartRequired: true` |
| `enabled: false` | at once: the server stops |
| everything else (`restart`, `health`, `autostart`, `resources`, `deploy`, …) | at once, without a restart |

When a restart is pending, `restartFields` lists all changed top-level fields since launch, including earlier edits. It omits values and disappears when the settings match again.

**Editing the file `envFile` names, or a secret's value, needs a restart too**, and `restartRequired` does not show it.

**How a `PATCH` merges:**

- `restart`, `health` and `stop` merge key by key, `health.http` included: send only the keys to change.
- **Every other field is replaced whole**, `env`, `args`, `dependsOn` and `deploy` included: read the entry, change
  it, send the full value. (`home-hosted edit --set env.NAME=value` and `update_server` merge `env` for you.)
- `null` clears `label`, `port`, `onDemand`, `bootstrap`, `deploy`, `dump` and `load`, and any key inside `restart`, `health` or
  `stop`. For another field send the value you want: `[]`, `{}`, `false`.
- A `deploy` that leaves out `secretEnv`, `undo` or `hookBranch` keeps the stored ones. Send `[]` to clear a list, and
  `"hookBranch": ""` for the default branch again.
- An unknown field is a `400`.

**Adding and removing:** a new entry is not started until you start it, or until the next `up` with `autostart`.
A duplicate id is `409 SERVER_EXISTS`. **Removing an entry stops it and deletes its logs,
history and secret values**; its data directories stay.

### Editing fields

Hand edits to the file (an editor, `git checkout`, config management):

- A changed, added or removed entry behaves as above.
- A file that does not parse or fails the schema is reported with its path, and the running config stays.
- While the file is unusable, or changed since the panel read it, a save is refused with
  `409 CONFIG_CHANGED_ON_DISK`. The panel reloads it; save again.
- `.hh/settings.json` is watched too. A new `control.host` or `control.port` waits for a panel restart. A
  revision that does not parse, or would newly expose the panel without a secret, is logged and not applied.
- A lowered `logs.keep` deletes the rotations above it.

A save from the panel sends only the fields you changed. If the entry changed elsewhere meanwhile, your edits
are kept and only they are saved. A cleared number box keeps its old value.

## Presets

The add-server panel offers Minecraft, Jellyfin, a Node app, a Python file server, Gitea, MongoDB, Docker Compose
and a chat bot. A preset only fills the form. Check two things:

- **The port.** Node, Python, Gitea and MongoDB take the form's. Minecraft reads `server.properties`, Jellyfin
  `network.xml`, a compose stack its own file: set `port` to what they use. The bot has none.
- **The working directory.** Python serves it; Minecraft needs the folder with `server.jar`.

## Deploying

A `deploy` block is a list of steps, run in the entry's working directory with its environment
(but [not its secrets](#secrets-and-deploy-steps)), then a restart:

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

Declare steps from a shell with one [`--deploy-step`](./CLI.md#declaring-servers) each. Run them with
`home-hosted deploy <id>`, **Deploy** on the card, or `POST /api/servers/:id/deploy`. All three wait for the
steps and for the restart to begin; only the command also waits until the server is
[healthy](./CLI.md#deploying).

- **A failed step ends the deploy and leaves the running process alone.** It is recorded and notified like a crash.
- **One at a time:** a second call is `409 DEPLOY_RUNNING`. Stopping the server cancels its deploy.
- A step's `cwd` resolves against the entry's. `timeoutMs` (default 5 minutes) kills a hung step.
- `restart` (default `true`) also starts a server that crashed during the deploy. One that was stopped or had
  given up before it stays down.
- A restart that is refused or crashes does not make the deploy a failure, unless it has
  [`undo` steps](#undoing-a-bad-deploy). The crash gets its own event and notification.
- The editor shows one step per line, `command arg "an arg with spaces"`, and keeps each line's `cwd` and
  `timeoutMs` by position.

### Deploying on a push

GitHub, Gitea, Forgejo, Gogs or GitLab can start the deploy.

```bash
home-hosted deploy-hook web --create     # prints the address and, once, the secret
home-hosted deploy-hook web              # is it set up?
home-hosted deploy-hook web --off
```

Paste both into the repository's webhook settings, for **push** events (GitLab: *secret token*), or use **Deploy
on push** in the server's config page. The Git host must be able to reach the panel, through
[a proxy route](./REVERSE_PROXY.md) or directly on your network.

- **Only a push to the default branch deploys**, or to `"hookBranch"` in `deploy`. Tags, deleted branches and
  other events are ignored; the server's log says why.
- **The steps must fetch the code**: the first is usually `git pull`. The webhook passes nothing on.
- A push during a deploy gets one more deploy after it, however many arrive.
- The host gets `202` at once. The result is in the server's activity, its log and the failure notification.
- The secret can start only this deploy. It is in the workspace secrets, so backups carry it. Removing the
  server ends the webhook.

From a script, sign the body as GitHub does:

```bash
body='{}'
sign=$(printf %s "$body" | openssl dgst -sha256 -hmac "$HOOK_SECRET" | sed 's/.* //')
curl -d "$body" -H 'Content-Type: application/json' -H "X-Hub-Signature-256: sha256=$sign" https://panel.example.com/_hook/deploy/default/web
```

### Undoing a bad deploy

`undo` steps run when a deploy goes wrong:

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

From a shell: `home-hosted edit web --set 'deploy.undo=[{"command":"git","args":["reset","--hard","{previousCommit}"]}]'`.

- **They run when** a step fails, or the restarted server crashes, is refused or is not
  [healthy](./CLI.md#deploying) in time. A command that exits and leaves another process serving counts as crashed.
- **They do not run when** a person stopped the server meanwhile. With `restart` off, or a server that was not
  up, only a failed step is undone.
- **After a bad restart** the server is restarted from what the undo steps brought back. After a failed step it is
  restarted only if the old process went down meanwhile.
- An undo step that fails ends the undo. Nothing is tried twice.
- **`{previousCommit}`** is the Git commit checked out before the first step, usable in any step's `args`. When
  Git names none, nothing is deployed.
- **`git reset --hard` throws away uncommitted changes**, and no undo takes back a database migration.
- The deploy counts as failed, and history and the notification say how the undo went. The API answers
  `409 DEPLOY_UNHEALTHY` once that is known, so the call takes longer, also with `deploy --no-wait`.
- Health restarts of this server wait until the deploy is over.

### When a step fails

The answer to that deploy (CLI, card, API, MCP) carries the step's number, its command, how it ended and its own
last lines: at most 15, each cut at 400 characters, 4 KiB in all. The whole output is in the server's log.

- With `?wait=false` nobody gets the lines. They are never in a notification, history, live state, metrics or
  the audit log.
- Terminal control sequences are removed, and only the last state of a line redrawn with `\r` is kept.
- `***` replaces the server's stored secrets, and any variable listed in `secretEnv` or with a name like a
  secret's (`*_TOKEN`, `*_PASSWORD`, …) from `env`, `envFile` or the panel's environment.
- **Masking is not a guarantee.** It misses a value that is encoded, escaped, split over lines or shorter than 6
  characters, and any secret the panel does not know. **The server's log is not masked.**

### Secrets and deploy steps

**A step does not get the entry's `secretEnv` values.** Name the ones it needs in `deploy.secretEnv`:

```json
{
  "id": "web",
  "command": "node",
  "secretEnv": ["DATABASE_URL", "NPM_TOKEN"],
  "deploy": { "steps": [{ "command": "pnpm", "args": ["install"] }], "secretEnv": ["NPM_TOKEN"] }
}
```

- Each name must also be in the entry's own `secretEnv`, or the save is refused.
- A withheld name is absent wherever its value would come from: the secret store, `env`, `envFile` or the
  panel's environment. The deploy log names what was withheld. A `${NAME}` elsewhere stays as written.
- **The rest of `envFile` reaches the steps.** List a name in `secretEnv` to withhold it too.
- `bootstrap` and backup hooks never get `secretEnv`.
- **This is not a sandbox.** A step runs as the panel's user and can read that user's files, `envFile` and
  `.secrets.json` included.

## `PATH`, and the program an entry runs

`command` is looked up on the `PATH` the **panel** was started with. Under systemd, a container or `sudo` that is
often shorter than your shell's:

```text
`node` was not found — is it installed, and is it on PATH for the user running the panel?
```

Fix it with, best first: an absolute path in `command` (`/usr/bin/node`); `PATH` in the entry's `env`; or, when
every entry fails, the unit's or container's `PATH`.

## A busy port

Before every start the panel checks the port. `onPortConflict` decides what happens when something listens on it:

| policy | what happens |
| --- | --- |
| `block` *(default)* | the entry goes to **conflict** (`port 4000 is already in use (pid 4242)`) and does not start |
| `warn` | it starts anyway |
| `follow` | adopts [a detached restart of this same entry](#when-a-program-restarts-itself); anything else blocks |
| `reclaim` | stops such a restart and starts its own supervised process; anything else blocks |
| `kill` | [stops whatever holds the port](#the-kill-policy), then starts |

To see the holder: `home-hosted ls --port <n>`. To free the port: `home-hosted free-port <id>`,
`start <id> --free-port`, **Kill what holds port N** on the card (**Free port** in the NOC console), or
`POST /api/servers/:id/free-port?workspace=<id>`.

**A port held by a server this panel supervises is never adopted or killed**, in any workspace. The refusal names
the one to stop:

```text
port 7021 is held by pid 2505354, which this panel supervises on media-box/photos —
stop that server instead
```

Over the API, `portState` reads `unknown` from the moment a process exits until the next probe.

### Docker and compose

A compose stack is one entry. `cwd` is the directory with `compose.yml`, `port` the published port:

```json
{ "id": "blog", "command": "docker", "args": ["compose", "up"], "cwd": "./blog", "port": 8080 }
```

- **Leave out `-d`**: with it the command exits at once and there is nothing to supervise.
- A stop ends the containers, then checks. One still up makes the entry a **conflict** that names it. Another
  stack is never touched.
- **A stack already up** (`restart: unless-stopped`, a manual `up -d`) cannot be adopted. `block` names the
  container and leaves it; `warn` starts the entry, which then supervises the stack.
- CPU, memory and `resources.maxRssBytes` count the containers when `command` is docker. While docker is
  unreachable they count the wrapper process.
- `free-port` and `kill` stop the container that publishes the port, through docker.

### When a program restarts itself

Some programs restart by starting a detached copy and exiting (a self-update, a re-exec).

| policy | what it does | cost |
| --- | --- | --- |
| `follow` | adopts the copy: pid, health, CPU and memory, stop, and a fresh start when it exits | its **output is not captured** |
| `reclaim` | stops the copy and starts a supervised process | one more restart |

Both show the entry as **detached** while adopted. The copy is recognised by the `HHOSTED_SERVER_ID` it inherits
(Linux, macOS), or by a program and arguments that match the entry's exactly (Windows, and as a fallback).

These still block; use `kill` for them:

- more than one matching holder (the pids are named);
- a copy running a different program, or with rewritten arguments;
- on macOS, an argument with a space in it;
- on Windows, an `npm` or `pnpm` `.cmd` shim, or a command line PowerShell cannot read.

The conflict message says when the holder is such a copy:

```text
port 4374 is already in use (pid 912) — pid 912 is a detached restart of this entry:
set onPortConflict to "follow" to adopt it, "reclaim" to replace it with a supervised process,
or "kill" to stop whatever holds the port
```

### An entry with no port that outlived the panel

The panel records each child's pid and start time, and checks them before the next spawn:

- alive and confirmed as this entry's → adopted;
- gone → the run is reported as ended (at boot, as a crash), and the start goes on;
- alive but not confirmed → the start is refused and names the pid. Stop that pid, or use `persistent: true`.

### The `kill` policy

1. Sends SIGTERM to every listener on the port, then SIGKILL after `stop.graceMs`.
2. Waits for the port to be free, then starts.
3. If the port is still held, goes to **conflict** with the pids it tried. It does not retry.

**It stops programs that are not the panel's**; the log names each pid. It never touches the panel or a process
the panel supervises.

## Persistent entries

Before a panel upgrade, check `hh status --json`. For a live process, `panelStopAction` says
`stop` or `leave-running` for a normal panel shutdown. Older panels may omit it.
Only a process launched persistent and still configured persistent stays up. Changing
persistence in either direction means the current process stops with the panel.
`--with-persistent` stops both groups.

`"persistent": true` keeps the entry running when the panel stops, restarts or is killed. The entry runs under a
**nanny**, a small process that owns it and writes its log; the panel reattaches to it on the next boot.
Turning it on takes effect when the server is next restarted.

| what you do | a persistent entry |
| --- | --- |
| `down`, `restart` (the panel), `stop-all` | keeps running, and the command says so |
| **Stop**, or disabling or removing the entry | stops |
| `down --with-persistent`, `restart --with-persistent` | stops, with the panel up or down. `restart` starts it again, `autostart: false` included |
| **Stop all** in the panel | asks: **Ignore** or **With persistent** |
| `POST /api/servers/stop-all?withPersistent=true` | stops |
| the panel starts, even with `--no-autostart` | is reattached, not restarted. A disabled one is not reattached |

- **A crash while the panel is away is reported, not restarted.** The entry is **crashed** on the next boot, with
  the exit code explained.
- **Its log is always written to a file**, even with `logs.persist: false`. A quiet log nobody is watching is read
  every one to two seconds.
- **For a program that restarts itself, use `reclaim`, not `follow`.** `onPortConflict` applies only when the
  nanny's state file is gone.
- **A nanny the panel cannot verify, or a program that outlived its nanny, is a conflict**, not a second copy.
  Check the reported process before you retry.
- CPU, memory and process counts are shown for the application and its nanny apart. The total and
  `resources.maxRssBytes` include both.
- **Before downgrading the panel**, turn the reverse proxy off and run `home-hosted down --with-persistent` with
  the current CLI.

### What still ends one

- **systemd** with the default `KillMode=control-group` kills the nanny too. Set `KillMode=process`.
- **A container** stops everything in it.

`down` gives the slowest stop its configured time (between 20 s and 10 minutes) before it forces the panel to
end, and then ends only the panel.

## Starting on the first visit

With `onDemand` and a [proxy route](./REVERSE_PROXY.md), the first visit starts the app. It stops after
`idleMinutes` without another (default 15, up to a week; `0` never stops it):

```bash
home-hosted edit wiki --set 'onDemand={"idleMinutes":30}'
home-hosted edit wiki --set onDemand=null                  # only a person starts it again
```

The visitor sees a "Starting" page that opens the app once it answers. A program gets `503` with `Retry-After`.

- **Only visits through the proxy count.** The app's own port neither wakes it nor keeps it running. An open
  connection (a WebSocket, a long download) keeps it running.
- **Background work ends with it.** An app that works with nobody visiting needs `autostart` instead.
- **Search engines and scanners wake public names too.** Ask for a
  [sign-in](./REVERSE_PROXY.md#who-may-open-an-app) and only signed-in people do.
- Visits count per hostname: two such servers at different paths of one hostname keep each other awake.
- Stopped by hand, it stays down until the next visit. Set `enabled` to `false` to keep it off.
- It is not stopped during a deploy, while a running server lists it in `dependsOn`, or while the proxy is off.
- While the panel is down, a sleeping app answers `502`.

## Orphaned processes

**A supervised server survives the panel being killed**, `persistent` or not, and is adopted on the next boot.
`persistent` adds surviving the panel's own `down` and `restart`.

An **orphan** is a process whose entry was renamed or removed while the panel was not running. **Servers** lists
each one's id, pid and start time with a **Stop it** button. Nothing kills it automatically.

## Where a server's output goes

Read it with `home-hosted logs <id>`, the Logs page or `GET /api/logs/:id`. The file is `.logs/<id>.log`.
A crashed or backing-off entry shows the last lines of its stderr on its card and page.

`.hh/<workspace>/.state/<id>.out` and `<id>.err` only carry output from the process to the panel: they are
emptied as they are read, not backed up, and deleted with the entry.

### A server that outruns the reader

The panel reads about 1 MB/s per stream. Past an 8 MB backlog it drops the oldest unread lines and logs
`the server wrote faster than the panel could read it — N KiB of its output was dropped`. The usual cause is a
program stuck in a log loop.

## CPU and memory history

The panel keeps **7 days** per server: the chart on its page, [`usage <id>`](./CLI.md#logs-and-usage),
`GET /api/servers/:id/usage`, or the MCP tool `server_usage`.

- One entry per 5 minutes: average and peak CPU, peak memory. CPU is percent of one core, summed over the server's
  processes, or its containers.
- A time with no reading (stopped, or the panel down) is a gap, never zero.
- Files are `.hh/<workspace>/.state/usage/<UTC date>.jsonl`, about 20 KB per server per day, not backed up.
- Removing a server ends its history. A killed panel loses at most the last minute.

## CPU temperature where the OS exposes none

**Host vitals** reads **n/a** where the machine offers no sensor: usual on WSL2, macOS and Windows.

To supply one, set a command that prints it under **Global settings → Host vitals → Temperature command**
(`host.tempCommand` in `settings.json`). It runs on every sample, and the first plausible °C number on stdout is
used. `tempCommandTimeoutMs` (default 5000) kills one that hangs. Leave it empty where the built-in probe works.

### WSL2

The Windows host can read the sensor through
[LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor):

```bash
home-hosted setup-temp --wsl
```

It writes a PowerShell helper, offers the ~6 MB download, and sets `host.tempCommand` once the helper answers.
**Global settings → Host vitals** has the same button on WSL.

| flag | what it does |
| --- | --- |
| *(none)* | reports whether a source is set, and lists the options |
| `--wsl` | writes the helper and offers the download |
| `--wsl --download` / `--wsl --no-download` | install without asking / never install. Both need `--wsl` |
| `--clear` | stop using it, and delete the helper when this home's command runs it. Used alone |

- It installs into `%ProgramData%\home-hosted`, which may ask for elevation.
- **The panel must run as Administrator**, or the sensor reads `0` and the panel reports "LibreHardwareMonitor
  needs administrator rights".
- Each sample takes a few hundred milliseconds: raise `host.intervalMs` to 15–30 s.
- A helper left by another Windows account may be undeletable from WSL; the error names the elevated
  `Remove-Item` command to run.
