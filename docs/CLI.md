# The CLI

`home-hosted <command>`, or `hh <command>` once installed. `home-hosted --help` lists every command and flag;
`home-hosted <command> --help` prints one command's.

| To | Commands |
| --- | --- |
| run the panel | [`up`, `down`, `restart`, `status`](#the-panel-and-one-server) |
| control one server | [`start`, `stop`, `restart <id>`, `free-port`](#the-panel-and-one-server), [`deploy`](#deploying) |
| see what runs, and why it fails | [`ls`, `show`](#declaring-servers), [`logs`, `usage`](#logs-and-usage), [`doctor`](#when-something-is-wrong) |
| change servers | [`add`, `edit`, `rm`](#declaring-servers), [`secret`](#secret-environment), [`history`](#undoing-a-config-change), [`import`](#coming-from-pm2-or-compose) |
| schedule commands | [`job`](#jobs) |
| publish an app | [`proxy`](#reverse-proxy) |
| manage access | [`account`](#accounts) |
| connect an AI agent | [`skills`, `mcp`](#teaching-the-agents-on-this-machine) |
| look after the panel | [`service`](#starting-at-boot), [`migrate`](#upgrading), [`workspace`](#workspaces), [`backup`, `ui-*`, `setup-temp`, `init`](#backups-uis-and-temperature) |

Rules a script can rely on: [For scripts](#for-scripts). The CLI runs on Node. Bun is experimental
(`bun dist/cli.js up` from a built checkout).

## The panel and one server

| command | what it does |
| --- | --- |
| `up` | starts the panel detached. `--port` and `--host` are saved for the next `up`. `--foreground` stays in this process (systemd, docker); `--print-config` only prints the effective config |
| `down` | stops the panel and every server it started, except [persistent](./SERVERS.md#persistent-entries) ones; `--with-persistent` stops those too |
| `restart` | `down`, then `up` with the same flags, which are checked first |
| `start <id>` | starts what it depends on, then the server, and waits until it is ready. `--free-port` frees its port first |
| `stop <id>` | stops only that server. With the panel down it can still stop a persistent one |
| `restart <id>` | restarts one server and prints the state it came back in, such as `running, healthy` |
| `free-port <id>` | asks whatever holds that server's port to stop. A process this panel supervises is refused |

- `up` with a panel already running says where it is and exits 0. If `--port` or `--host` differ it exits 1 and
  points at `restart`.
- To move the panel's port or address without stopping servers, use **Global settings → Listener**.
- `start` and `restart <id>` wait up to the entry's `health.startTimeoutMs`. A server that runs but never answers
  stays supervised: exit 0, with a note that it is unhealthy.
- Starting a running server, or stopping a stopped one, says so and exits 0.
- **`--json`** on `start`, `stop`, `restart <id>` and `free-port` prints `{ ok, id, workspaceId, status, health }`,
  plus `already` when there was nothing to do, `dependents` after a stop, and the `port` and pids `free-port` acted
  on. A refusal is `ok: false` with `error` and maybe `code`, and exits 1. `status` and `health` are missing when
  nothing could read them; `health` stays `unknown` for a server with no port.

## Accounts

An **account** is an id and a secret that sign in to the panel and authenticate the API as
`Authorization: Bearer <id>:<secret>`. The secret is shown once; only a hash is stored.

```bash
home-hosted account create admin                  # every scope; prints the secret once
home-hosted account create monitor --scope read   # cannot start or change anything
home-hosted account ls                            # ids, labels, scopes; never a secret
home-hosted account edit monitor --disable        # refuse it without deleting it (--enable undoes it)
home-hosted account edit admin --no-two-step      # lost the phone and the recovery codes
home-hosted account edit agent --servers gateway  # only this server's control, logs and usage
home-hosted account grant agents --scope admin --for 1h  # extra scopes that end by themselves (--end: now)
home-hosted account secret admin                  # a new secret: prompts, or HHOSTED_SECRET=…
home-hosted account revoke monitor                # at once; its sessions end too
home-hosted account reset admin                   # locked out: prints a new secret
home-hosted account shared --create               # one account for every agent on this machine
home-hosted account disable-auth                  # sign-in off; the accounts are kept
home-hosted account enable-auth                   # and back on
```

- `--scope` takes a comma-separated list of `read`, `logs`, `lifecycle`, `config`, `proxy`, `apps`, `admin`;
  `create` gives all by default. `-w` limits the account to workspaces, `--servers` to server ids
  (`--servers ""` lifts that limit, `--servers -` allows none). What each covers:
  [SECURITY.md](./SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something).
- `HHOSTED_SECRET` sets your own secret on `create`, `secret` and `reset`. `--label` names the account.
- `revoke` refuses the last account that can sign in.
- `reset` works on the machine that runs the panel, with no sign-in. Without an id it picks an `admin` account. It
  also enables the account and turns its two-step sign-in off.
- `--json` works on `create`, `ls`, `edit`, `revoke`, `reset` and `shared`.
- Accounts are managed with this CLI or a signed-in `admin` session, never with a bearer credential.

For a script, make an account with only what it needs. It can sign in to the UI too, so revoke it if its secret may
have leaked:

```bash
home-hosted account create deploy-hook --scope lifecycle -w media
curl -H "Authorization: Bearer deploy-hook:$SECRET" http://127.0.0.1:3999/api/state   # <id>:<secret>
```

### The shared account

`account shared` manages one account, `agents`, for every agent and tool you run on this machine:

```bash
home-hosted account shared                        # its state, scopes and local address; never the secret
home-hosted account shared --create               # every scope but admin, unless --scope says otherwise
home-hosted account shared --rotate               # a new secret; copies of the old one stop working
home-hosted account shared --header http://127.0.0.1:3999 | curl -q --noproxy '*' -sS -H @- http://127.0.0.1:3999/api/state
home-hosted account revoke agents                 # ends it for every agent
```

- **`--create` gives `read`, `logs`, `lifecycle`, `config` and `proxy`.** `config` runs commands as you; for less, pass
  `--scope read,logs,lifecycle`. With `-w`, `proxy` is left out, because it covers the whole panel.
- `--create` and `--rotate` ask first, or need `--yes` without a terminal. Neither prints the secret.
- To change an existing one, use `account edit agents`.
- **`--header <url>` is the only way to read the secret.** It writes only to a pipe, and only while this home's own
  panel answers at that URL.
- `--rotate` refuses an account that has `admin` and whose secret is not kept here, or that is the only way to sign in.
- The state is `ready`, `none`, `unheld` (its secret is not here, or others can read the file), `stale` (its secret
  changed elsewhere) or `disabled`. `--json` adds `changed`, `file`, the scopes and, while the panel answers, `url`.

Where the secret is kept and who can use it: [SECURITY.md](./SECURITY.md#agent-access).

## Declaring servers

```bash
home-hosted add web --port 4000 -- node server.js            # everything after -- is the command
home-hosted add api --cwd ./api --autostart -- pnpm start    # --cwd relative to --project
home-hosted add db -w media --persistent -- ./start-db.sh
home-hosted add app --secret-env DATABASE_URL,API_KEY -- node app.js   # declares the names only
home-hosted add web --set env.NODE_ENV=production --set health.mode=http -- node server.js
home-hosted ls                                               # ID STATUS PORT COMMAND; --all, -w media, --json
home-hosted ls --port 4000                                   # who declares the port, and what listens on it
home-hosted show web                                         # its live state and whole declaration
home-hosted show web --events 20                             # what happened to it, newest last
home-hosted edit web --set port=4001 --set env.LOG=debug     # any field; one key of env, the rest kept
home-hosted edit web --unset env.LOG --set health.http.path=/healthz
home-hosted edit web --deploy-step 'git pull' --deploy-step 'pnpm install' --deploy-step 'pnpm build'
home-hosted edit web --patch changes.json                    # or --patch - for stdin; --dry-run to check
home-hosted rm web                                           # stops it, then removes it (asks; --yes)
```

All of these work with the panel down, on the config file (except `rm` of a persistent entry, which may still be
running). Every field: [SERVERS.md](./SERVERS.md#field-reference).

**`add`**

- **It does not start the server**, `autostart` or not: run `start <id>`.
- The command is a program and its arguments: `-- node server.js`, not `-- "node server.js"`.
- An id is lowercase letters, digits, `-` and `_`, starting with a letter or digit. One the workspace already has is
  refused. `add` never creates a workspace.
- `--secret-env NAME` declares a secret's name; store its value with [`secret set`](#secret-environment).

**`edit`** (`add` takes the same `--set`, `--patch` and `--deploy-step`)

- **A running server keeps its old settings until `restart <id>`.** `edit` says whether this change
  [needs one](./SERVERS.md#changing-a-server).
- `--set key=value` takes a dotted key. A value that reads as JSON (`8080`, `true`, `null`, `["a"]`, `{"x":1}`) is
  parsed; anything else is text. A text field keeps what you typed: `env.PORT=8080` is `"8080"`.
- `--set` changes one key of `env`, `restart`, `health` or `stop` and keeps the rest. A list is set whole:
  `--set 'args=["server.js"]'`.
- `--unset health.http.path` returns a key to its default; `--unset env` or `--unset args` empties it.
- `--patch` takes the body of `PATCH /api/servers/:id`.
- `--deploy-step` takes one [deploy](#deploying) step as a command line. Repeat it in order: together they replace the
  whole list, with its `cwd`s and timeouts; the rest of `deploy` stays. No shell runs a step, so `&&`, `>` or `X=1 cmd` is refused; use
  `--deploy-step "sh -c 'a && b'"`. It cannot be combined with steps in `--set` or `--patch`.
- The id cannot change.

**`ls`**

- `unhealthy` means it runs but fails its health check. The last line names the other workspaces.
- `--json` rows add `workspaceId`, `health`, `url`, `pid`, `lastError`, `restartRequired`, and `attention: true` where
  it applies; `status` there stays the process state. Live fields are `null` with the panel down.
- `otherWorkspaces` is `{ id, servers, running, needingAttention }`, and is left out when it cannot be read.
  `ls --all --json` has `workspace: null`. With the panel down, a workspace that cannot be read is named on stderr and in
  `unreadableWorkspaces`, and the exit code is 1.
- `--port <n>` looks in every workspace and adds `port: { number, listening, pids, owners }`. `owners` names the pids
  that are this panel's. `listening` with no `pids` means another user's process or a docker port holds it.

**`show`** prints why it failed, health, uptime, the last crash, whether it runs with older settings, the declaration
and the last events. `--events <n>` reads that many from the history file and adds `events` to `--json`
(`{ serverId, ts, type, detail, runtimeMs?, outcome?, actor? }`). A `start` event's `detail` is always empty.

**`rm`** also deletes the server's logs, history and secret values. With the panel down, only the entry is removed. Its data
directories stay.

## Secret environment

An entry holds only a secret's **name**, in `secretEnv`; the value is in the workspace's secrets file.

```bash
home-hosted secret set app DATABASE_URL          # prompts without echo
printf '%s\n' "$DATABASE_URL" | home-hosted secret set app DATABASE_URL --stdin
home-hosted secret set app API_KEY --declare     # a new name: declares it and stores the value
home-hosted secret ls app                        # the names, and which have a value
home-hosted secret unset app DATABASE_URL
```

- **A running server keeps its old values** until the `restart` that `set` and `unset` print (`restartRequired: true`
  with `restartCommand` in `--json`). A job reads its secrets at each run.
- The id is a server or a [job](./JOBS.md#a-jobs-secret-environment); a server wins when both have it.
- `set` refuses an undeclared name and prints the `--declare` command. A blank value is refused: use `unset`.
- The prompt takes one line; use `--stdin` for several.
- No command prints a value. `set` and `unset --json` print `{ server|job, workspace, name, stored }`, with
  `nameAdded: true` when `--declare` added the name.
- `add` and `edit` warn when a plain `env` variable is named like a secret (`*_TOKEN`, `*_PASSWORD`, `*_SECRET`, …) and
  print the commands that move it.

## Deploying

`deploy` runs an entry's [`deploy` steps](./SERVERS.md#deploying), restarts it and **waits until it is healthy**.

```bash
home-hosted deploy web              # every step, a restart, then healthy
home-hosted deploy web --no-wait    # return once the restart was started
home-hosted deploy web --json       # { server, ok, deployed, restart, status?, health?, error? }
home-hosted deploy-hook web --create  # deploy whenever its repository is pushed to
```

- **It exits 1** when a step fails, the restart is refused, or the server crashes, is stopped or is not healthy in time.
- **Healthy** is the entry's own health check. With the check off, its port must answer; with no port, it must stay up
  for a second.
- **The wait** is `health.startTimeoutMs`, plus the time an http check needs to call a server unhealthy. Each step has
  its own `timeoutMs`.
- With `--json`, `deployed: true` and `ok: false` means the steps worked but the server did not come up. A failed step
  prints no document, only the reason on stderr.
- **A failed step** prints its number, command, exit code or timeout, and
  [its last lines](./SERVERS.md#when-a-step-fails). `logs <id>` has the rest.
- With [`deploy.undo`](./SERVERS.md#undoing-a-bad-deploy) steps a bad deploy is taken back. It still exits 1.
- A server that was stopped, or has `deploy.restart` off, is not restarted: exit 0.
- **With the panel down** it runs the same steps and restarts nothing. `--json` is then
  `{ server, ok, failedStep?, error?, failure?, durationMs }`, with `failure` as in
  [API.md](./API.md#a-failed-deploy-step).

## Jobs

A [job](./JOBS.md) runs a command on a schedule or by hand. Every `job` command needs a running panel.

```bash
home-hosted job add cleanup -- ./cleanup.sh        # manual only
home-hosted job run cleanup
home-hosted job add nightly-backup --schedule "0 3 * * *" -- ./backup.sh   # --set/--patch for any other field
home-hosted job edit nightly-backup --set timeoutSeconds=1800 --set env.TARGET=s3
home-hosted job rm nightly-backup               # stops a run in flight, then removes it (asks; --yes)
home-hosted job ls                              # id, expression, NEXT run, LAST outcome and duration, state
home-hosted job ls --json                       # { jobs: [...] }, the rows of GET /api/jobs
home-hosted job run nightly-backup              # waits; exits 0 only when the run's outcome is ok
home-hosted job run nightly-backup --json       # { job, ok, runId, outcome, exitCode, signal, startedAt, endedAt, … }
home-hosted job run nightly-backup --detach     # starts it and prints the run id
home-hosted job stop nightly-backup             # ends the run in flight
home-hosted job enable|disable nightly-backup   # switches its schedule on or off
home-hosted job runs nightly-backup             # the last runs, newest first
home-hosted job log nightly-backup              # what its runs wrote, newest last
home-hosted job log nightly-backup --run <id>   # one run's lines; --follow keeps printing new ones
home-hosted job log media/nightly-backup --search error --lines 20   # another workspace; the last 20 matches
```

- `job run` prints the outcome; the output is in the job's log. A second run while one is in flight is refused
  (`JOB_RUNNING`).
- `NEXT` is `never` for an expression that cannot come due, and `—` for a disabled or broken job.
- `job log` reads the last 5000 lines at most, for `--lines` and `--search` too. `--follow --json` prints one
  `{ job, line }` object per line.

## Workspaces

```bash
home-hosted workspace ls                        # id, label, running/declared
home-hosted workspace add media --label "Media"
home-hosted workspace rename media "Media box"
home-hosted workspace rm media                  # stops its servers, deletes its config, secrets and logs (asks; --yes)
```

- Everything but `ls` needs a running panel.
- Every other command acts in the default workspace; `-w <id>` picks another.
- `show`, `logs`, `usage` and the `job runs` and `job log` commands also take `<workspace>/<id>`, as `status` prints it.
  A command that changes something takes only `-w`, and prints the form to paste.

## Reverse proxy

What a route is and what the engine does: [REVERSE_PROXY.md](./REVERSE_PROXY.md). Every `proxy` command needs a running
panel, and takes effect at once.

```bash
home-hosted proxy install                                       # download the engine (once; again to update it)
home-hosted proxy on --email me@example.com --http-port 4480 --https-port 4443
home-hosted proxy add git --host git.example.com --server gitea # to a managed server; -w <workspace>
home-hosted proxy add nas --host nas.lan --url http://10.0.0.5:8080 --tls off
home-hosted proxy ls                                            # hostname, target, state, certificate
home-hosted proxy edit git --path /git                          # only the fields named change; --path / is the whole host
home-hosted proxy edit git --sign-in                            # ask for an account; --networks <ranges>, --open
home-hosted proxy disable git                                   # stays configured; enable brings it back
home-hosted proxy rm git                                        # asks; --yes
home-hosted proxy status                                        # the engine, its ports, its last error
home-hosted proxy off                                           # every route goes dark, none is lost
```

- **A route is open to everyone** until you add
  [`--sign-in` or `--networks`](./REVERSE_PROXY.md#who-may-open-an-app).
- A public hostname needs the e-mail. `--panel` (the panel itself as the target) needs authentication and your own secret.
- **Saved is not applied.** When the engine does not take a change (not installed, a busy port), the change stays saved,
  the reason is on stderr and in `applyError`, and the exit code is 1. Fix the cause, then run `proxy on`.
- `add`, `edit`, `enable` and `disable --json` print `{ route }`; `on`, `off`, `install` and `status --json` print the
  engine's side.
- `edit --server <id>` without `-w` keeps the route's workspace; `add` takes the default one.
- `install` is refused while the engine runs: `proxy off`, `proxy install`, `proxy on`. `--tag <version>` picks a release.
- Of two changes made in the same instant, the last one wins.
- DNS-01, uploaded certificates, staging and `upstreamSkipVerify` are set in the UI or the API. `edit` keeps them, except
  that a new target clears `upstreamSkipVerify`.

## Undoing a config change

```bash
home-hosted history ls                 # servers, jobs and settings of the default workspace, newest first; -w <workspace>
home-hosted history ls --panel         # the panel-wide settings and the reverse proxy
home-hosted history undo mb1x2c9f3a21  # asks first; --yes. Add -w or --panel as for ls
```

Each change shows who made it and every value before and after. **Undo takes back only that change** and keeps later
ones. It is refused when the same setting changed again since. Undoing an undo redoes the change. Both UIs have the same
list in their settings.

- Undoing an added server or job stops and removes it. A removed one comes back at the end of the list, not started, and
  without its secret values, logs or files; `undo` names the secrets to set again.
- The last 200 changes of each workspace and of the panel are kept, in `.logs/config-changes.ndjson` beside the config
  (0600). **Old values stay there.** The list hides webhook headers and what is named like a secret; that is a guess, so
  declare secrets in `secretEnv`.
- A difference that changes nothing (a default value, the order of servers, an unknown key) is left in the file and named.
- An edit to a config file is recorded only while the panel runs.
- Accounts, secrets, certificates and workspaces have no undo.

## What `status` tells you

```text
home-hosted <version>
  status     running
  servers    2 of 3 up
             worker  crashed  ← needs attention: exited with code 1
             web     running
             api     running
  problems   job nightly  ← the last run failed with exit code 2  (only when there are any)
  pid        4242 · up 2h 14m
  url        http://127.0.0.1:3999 (http)
  …          project, state (--home), panel log and per-server log paths, ui
  login      default / k7mq-x2pd-9fh  (only while the first-run secret is in use)
```

It exits 0 when the panel is up, also when a server needs attention.

- With `authRequired: false` it shows `access` in place of the login:
  `/api on direct loopback: no credential needed`. That covers neither remote requests nor account management.
  `--json` leaves `authRequired` out when it is not known.
- With the [update check](#hearing-about-a-new-release) on and a newer release out, it adds `update`.

**`status --json` with the panel answering:**

- `entries`: every server of every workspace, `{ workspaceId, id, status, health }`, plus `attention: true`,
  `lastError` and `unhealthySince` where they apply. `status` is the process state: an unhealthy server is `running` with
  `health: "unhealthy"`.
- `problems`: `{ kind, workspaceId, id?, message }`. `kind` is `config` or `jobs-file` (a file the panel cannot apply),
  `orphan` (a process no entry declares), `job-broken` or `job-failed`.
- `inventory`: `api` is the path that lists workspaces and servers, `spec` the OpenAPI document. `cliAccess: "owner"`
  means the local `ls` and `show` have no account limits.
- A key an older panel cannot answer is left out.

**Always there: `running` and `liveness`.**

| `liveness` | Means |
| --- | --- |
| `live` | the recorded pid is this panel |
| `unknown` | the pid is alive but its start time cannot be read; counted as running |
| `gone` | nothing is running |
| `recycled` | another process has the recorded pid; nothing is signalled |

**When something is off:**

| key | means |
| --- | --- |
| `answering: false` | the process exists but does not respond |
| `exitedCleanly` | the panel is not running. `true`, with `lastStopAt`: someone ran `down`. `false`: it died |
| `answeringWithoutRecord` | `run.json` is missing, but this home's panel answers. `down` refuses to guess what to stop |
| `portTakenByOther` | something else holds the port: `up` needs another `--port` |
| `persistentRunning` | persistent entries still running without the panel |
| `survivors` | every server that outlived the panel, `{ workspaceId, id, pid, persistent, verified }`. `verified: false`: the pid could not be confirmed as that server |

`down` signals the recorded process only after it confirms that it is still the panel.

## When something is wrong

```bash
home-hosted doctor          # what is wrong, and the command or action that fixes each
home-hosted doctor --all    # the passed checks too
home-hosted doctor --json   # { ok, checks: [{ id, status, title, detail?, fix?, workspace?, server? }] }
```

`doctor` only reads, prints no secret, works with the panel up or down, and takes about five seconds at most. `status` is
`ok`, `warning`, `problem` or `unchecked`. It exits 1 when there is a problem.

| `id` starts with | Looks at |
| --- | --- |
| `state.` | the state folder exists, is writable, and (Linux, macOS) it and the secret files are owner-only |
| `config.` | every config file parses; its warnings, pending migrations, broken jobs and unknown names |
| `panel.` | running and answering, a stale `run.json`, its version, who holds its port |
| `boot.` | a [boot service](#starting-at-boot) is installed and enabled, whoever wrote it |
| `servers.` | commands and working directories of enabled entries, shared ports, `dependsOn`, `secretEnv` names with no value; with the panel up, what needs attention |
| `disk.` | each watched disk against your threshold (**Global settings → Host vitals**) |
| `backups.` | switched off, no archive, older than two schedule intervals, a failed run or off-site copy |
| `access.` | a first-run or short secret on a panel other machines can reach |
| `proxy.` | with the proxy on: the engine, expiring certificates, whether each public hostname resolves here |
| `ddns.` | with the panel up: each record's last error |

- A hostname is compared with this machine's addresses and the public one dynamic DNS detected. Without that, a name that
  resolves elsewhere is `unchecked`.
- Commands are looked up on the `PATH` of the shell running `doctor`, unless the panel already runs the entry.
- With the panel down, a relative `cwd` needs `--project <dir>` or a `run.json` left behind.

## Coming from pm2 or compose

`import` **prints a plan and writes nothing** until you pass `--confirm`. It never starts anything: run
`home-hosted start <id>` when you are ready.

```bash
home-hosted import pm2 ecosystem.config.json            # the plan
home-hosted import pm2 ecosystem.config.json --confirm  # and write it
home-hosted import compose docker-compose.yml --id stack --confirm
```

**pm2**: each `apps[]` element becomes one entry. `--env <name>` lays each app's `env_<name>` over its `env`.

| pm2 | becomes |
| --- | --- |
| `name` | `id` (slugified; two names that give one id are refused) |
| `script`, `interpreter` | `command` (the interpreter, default `node`) and `args[0]` (the script) |
| `args` | the rest of `args`, split on whitespace; a quoted argument is reported |
| `cwd`, `env` | `cwd`, `env` |
| `env` whose name reads as a secret (`API_KEY`, `*_TOKEN`, …) | `secretEnv`; the value goes to the workspace's secrets file |
| `autorestart`, `max_restarts` | `restart.enabled`, `restart.maxRetries` |
| `max_memory_restart` | `resources.maxRssBytes` (`200M`, `1G`, or bytes) |
| `watch`, `cron_restart`, cluster `instances` | **not carried**; each is reported by name |

A `.js`, `.mjs` or `.cjs` ecosystem is code that has to run to be read: pass `--allow-js` or export JSON.

**compose**: one entry per stack, running `docker compose -f <file> up`. `--id` names it (default: the file's directory).

## Logs and usage

```bash
home-hosted logs                 # the panel's console
home-hosted logs --follow        # like tail -f
home-hosted logs web --lines all # one server's whole log (default: the last 50 lines)
home-hosted logs staging/api     # a server in another workspace (or: logs api -w staging)
home-hosted logs web --search "connection refused" --since 2h   # why it failed, lately
home-hosted logs web --stream stderr --timestamps               # when each error was written
home-hosted logs --all --search error --since 1h                # every server and job at once
home-hosted usage                # CPU and memory per server, loudest first
home-hosted usage web --since 24h   # one server's history: a leak, or what led to a crash
```

`logs` reads files, so it works when the panel does not answer.

- `--search <text>` ignores case. `--stream` keeps `stdout`, `stderr` or `system` (the panel's notes, such as an exit
  code). `--since` takes an age (`30m`, `2h`, `3d`) or an ISO date, in local time unless it has an offset.
- **Filters read the whole log**, rotations included, then keep the last `--lines` matches. With `--json`, `matched` counts
  them all.
- `--follow` takes `--search` and `--stream`, not `--since`.
- `--all` prints the newest lines of every server and job, in every workspace or the one `-w` names, in time order. It
  reads the last 100,000 lines of each log and does not take `--follow`.
- The panel's own console takes only `--search`.

`usage` shows a dash for a stopped server; `STARTS` counts start events, so a flapping server stands out. `usage <id>`
prints that server's [recorded history](./SERVERS.md#cpu-and-memory-history): sparklines (`·` is no reading) and up to
about 24 rows with starts, exits and crashes. `--since` goes back 7 days at most (default `24h`), and `--json` prints every
point. It needs a running panel.

## Backups, UIs and temperature

- **`backup`** `list`, `create`, `restore`, `test`, `copy`, `password`, with the panel up or down:
  [BACKUPS.md](./BACKUPS.md).
- **`ui-switch`** installs a UI from a release asset (`--repo`, `--tag`, `--asset`, `--list`) or a zip
  (`--file <path|url>`). **`ui-update`** follows its releases (`--check` only reports). Both read `--token`,
  `GITHUB_TOKEN` or `GH_TOKEN`. **`ui-revert`** goes back to the stock UI. Building one:
  [UI_CREATION.md](./UI_CREATION.md).
- **`setup-temp`** sets up CPU temperature where the OS exposes none:
  [SERVERS.md](./SERVERS.md#cpu-temperature-where-the-os-exposes-none).
- **`init`** scaffolds a project that keeps its state in the repo (`--dir`, `--name`, `--pm`, `--no-install`, `-y`).

## Teaching the agents on this machine

A **skill** teaches an agent when and how to use the panel. **MCP** gives it tools.

### `skills`

```bash
home-hosted skills                          # ~/.agents/skills and ~/.claude/skills
home-hosted skills --dir ~/my-harness/skills   # a directory of your own, kept current
home-hosted skills export ./out             # one untracked copy: ./out/home-hosted/SKILL.md
home-hosted skills export -                 # print it, e.g. into an agent's memory
home-hosted skills status                   # every root, and whether it is current
home-hosted skills uninstall                # every root that has it, --dir ones included
```

- **The skill is guidance; it does not restrict a shell** ([agent access](./SECURITY.md#agent-access)). It asks an agent
  that uses the CLI to keep to the scopes and limits of [`account shared`](#the-shared-account). With no shared account,
  no limits apply.
- `--target agents` or `--target claude` writes one of the two default roots. `--dir` adds your own, and `up` keeps it
  current.
- **Its commands reach this panel**: `hh` when that is home-hosted's, else a `hh` shell function with this install's
  absolute path, plus `--home` outside `~/.home-hosted`. Run `skills` from the install and home the agents should use.
- **The panel refreshes an installed skill when it starts**, also after a hand edit. It never installs one, replaces a
  newer release's, or touches one that points at another home.
- `update` rewrites it only where it is installed. `uninstall` removes only `SKILL.md`; other files in the folder stay.

### `mcp`

`mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server over stdio. Register it with what
`--print-config` prints:

```bash
home-hosted mcp --print-config --scope read,logs  # {"mcpServers": {"home-hosted": {"command": …, "args": […]}}}
home-hosted mcp --print-config --scope read,lifecycle
```

| `--client` | what it prints | goes into |
| --- | --- | --- |
| `json` *(default)* | the `mcpServers` block | Cursor, VS Code, Gemini CLI, Claude Desktop, a `.mcp.json` |
| `claude` | the same block, plus the `claude mcp add-json` command that adds it | `.mcp.json` in a project, or Claude Code's own config |
| `codex` | a `[mcp_servers.home-hosted]` TOML table | `~/.codex/config.toml` (or a project's `.codex/config.toml`) |

**Without `--scope` it acts with every scope**, like the rest of the CLI. Start with `--scope read,logs`. For another
machine, or a client that connects over HTTP, use [`POST /api/mcp`](./API.md#mcp).

| Tools | For |
| --- | --- |
| `list_workspaces`, `list_servers`, `get_server`, `server_history`, `server_usage` | what runs, its state, its past |
| `server_logs`, `search_logs`, `job_log` | output |
| `start_server`, `stop_server`, `restart_server`, `snooze_server`, `free_port`, `deploy_server` | control |
| `add_server`, `update_server`, `remove_server`, `config_history`, `undo_config_change` | configuration |
| `list_jobs`, `add_job`, `update_job`, `remove_job`, `run_job` | jobs |
| `list_proxy_routes`, `add_proxy_route`, `update_proxy_route`, `remove_proxy_route` | proxy routes |
| `list_backups`, `create_backup`, `test_backup` | backups |

Each tool runs the matching `/api` route, with its validation, refusals and history.

- **Order:** `list_workspaces`, then `list_servers` once per workspace, then name the workspace in every call. With
  `logs` alone, supply the workspace and id yourself.
- **Changing:** `update_server` and `update_job` merge `env` key by key; `null` removes a variable. Restart only when the
  answer says `restartRequired: true`. `warnings` says when an `env` names a secret.
- **Starting:** without `waitSeconds`, `start_server` and `restart_server` only acknowledge; check `get_server`. With it
  (1 to 50) they answer `ready`, `running` (nothing checks its health), `starting`, or what went wrong.
- **Deploying:** a deploy can succeed while its restart is refused: read `restart.outcome`.
- **Jobs:** match `run_job`'s `runId` to `last.runId` in `list_jobs` before you report `last.outcome`.
- **`free_port` and `freePort` can kill an unrelated process or stop a container.** Check the listener first.
- **Logs:** `server_logs` takes `search`, `stream` and `after`, the cursor an earlier answer ended with. With
  `logs.persist` off it reads only the lines in memory, and says so.
- **Process output is marked as untrusted**: it comes between `BEGIN` and `END UNTRUSTED OUTPUT` lines with a random
  marker, without terminal control sequences. In structured content they are the first and last items of `lastStderr`.
- **Not available:** panel-wide settings, switching the proxy on, its ports and certificates, a route to the panel itself,
  restoring or deleting a backup, and the password of an encrypted archive.
- **With the panel down** the server still answers discovery and `tools/list`, and a tool call says how to start it.
- Protocols: `2026-07-28` (`server/discover`, stateless) and `2024-11-05` … `2025-11-25` (`initialize`).
- Each call adds a line to `.hh/.logs/mcp-calls.ndjson` (0600, rotated at 5 MiB): time, channel, account, tool, workspace
  and id, outcome and duration. No arguments or answers.

## Starting at boot

```bash
home-hosted service install           # this account: systemd --user, a LaunchAgent, a logon task
home-hosted service install --startup # Windows only: a Startup-folder .cmd, needs no administrator
home-hosted service install --system  # the machine, at boot (sudo / an administrator)
home-hosted service install --print   # the unit on stdout, nothing written or run
home-hosted service status            # whether it is installed, and what the manager says
home-hosted service uninstall         # stop it, unregister it, remove the file
```

The unit runs `up --foreground` with this home, this project and the installing shell's `PATH`. It is named
`home-hosted`, or `home-hosted-<8 hex>` for a home other than the default.

- **`install` is refused while this home's panel runs**: run `down` first. The service then starts the panel, which starts
  the servers marked `autostart`. `--startup` starts nothing until the next logon, so it installs beside a running panel.
- **After `down` the panel stays down** until the next boot or `systemctl start`. It restarts only after a failure.
- Stopping the service leaves persistent entries running.
- **Linux, user service:** it waits for a login after a reboot. `loginctl enable-linger <you>` removes the wait.
- **Windows:** a scheduled task needs an administrator. `--startup` does not, but has no restart policy.
- **In a container `install` refuses.** Use the container's restart policy (`--restart unless-stopped`).
- **As a project dependency:** run `pnpm exec home-hosted --home ./state service install` from the project root. It
  follows `node_modules/home-hosted`, so upgrades keep working. Moving the project or Node needs a reinstall, and so does
  an older service that points into a versioned `.pnpm` directory.
- An existing unit is not overwritten, and `status` and `uninstall` change only a file this command wrote. `status` and
  `doctor` also recognise a unit from another tool, or a panel that runs as an `autostart` server of another one.

## Upgrading

Update the package the way you installed it, then run `home-hosted restart`.

```bash
home-hosted migrate --dry-run   # what would change, writes nothing
home-hosted migrate             # asks once before any schema step, keeps a .bak beside each file
```

- `-y/--yes` (or `HHOSTED_MIGRATE=allow`) applies without asking.
- A newer release reads an older config, and keeps and reports keys it does not know. A config it cannot read (a wrong
  value, a duplicate id, a newer schema) stops `up` with the exact problem.
- A job still declared in `servers.config.json` moves to `jobs.config.json`. What a job cannot have is named and left in
  the `.bak`.
- What each release needs: the [release notes](https://github.com/NamesMT/home-hosted/releases).
- **From 0.6.x:** install the latest 0.7.x, run it once, then upgrade.

### Hearing about a new release

Off by default. Switch on **Global settings → Interface → Tell me when a new release is out** (or
`"control": { "updateCheck": true }` in `.hh/settings.json`), and about once a day the panel asks `registry.npmjs.org`
([what it sends](./SECURITY.md#the-update-check)). A newer stable release then shows in the UI and in `status`, with what
you must do when upgrading. **Nothing is downloaded or installed.**

## For scripts

**Exit codes and output**

- `--json` prints **one JSON document on stdout, or nothing**. Check the exit code first. A refusal goes to stderr;
  `start`, `stop`, `restart <id>`, `free-port`, `job run` and a `proxy` change that was saved but not applied print it as
  the document. `logs --follow --json` prints one `{ path, line }` object per line.
- **`start` and `restart <id>`** return once a server with a `port` is running, so `start web && curl …` works; one
  without a port is watched for a second. They exit 1 for a crash, and for a server still `starting` when the wait ends.
  **One that runs but never answers exits 0**: to require health, read `health` from `--json`.
- **`backup create`, `backup restore` and `import`** without a terminal print the plan and **exit 1** unless given
  `--confirm`. With `--json` and no `--confirm` they print the plan and exit 0.
- `import` exits 1 when any entry is refused or fails to write.
- Piping into `head` or `grep -q` exits 0, so `set -o pipefail` is safe.

**Input**

- A numeric flag must be a whole number, and a flag a command cannot use is refused.
- `--home <dir>` and `--project <dir>` (or `HHOSTED_HOME`, `HHOSTED_PROJECT`) work on every command.
- `HHOSTED_CLIENT=<name>` labels a script's changes in history and the
  [audit log](SECURITY.md#who-changed-what).
- When input ends (Ctrl-D), a yes/no question is a **no**; any other question exits 1.
- Commands that only look (`status`, `doctor`, `logs`, `usage`, `backup list`, a backup plan) never create state files.
