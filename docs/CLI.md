# The CLI

`home-hosted <command>`, or `hh <command>` once installed. `home-hosted --help` lists every command and
flag; `home-hosted <command> --help` (or `home-hosted help <command>`) prints one command's. A
misspelled command or flag suggests the one you meant. This page is what each command does; the rules
a script can rely on are at the end, under [For scripts](#for-scripts).

The npm command runs on Node. Bun is experimental (`bun dist/cli.js up` from a built checkout): the
panel, its nannies and an installed service use the runtime that started the CLI, and a nanny already
running keeps its own.

## The panel and one server

- **`up`** starts the panel detached. `--port`/`--host` are saved to `settings.json`, so the next plain
  `up` binds the same way. With a panel already running it says where and exits 0 — unless
  `--port`/`--host` ask for something else, which is refused (exit 1) and points at `restart`.
  `--print-config` prints the effective config and starts nothing; `--foreground` stays in this
  process (systemd, docker).
- **`down`** stops the panel and every server it started. Persistent entries keep running unless
  `--with-persistent`.
- **`restart`** with no id is `down` then `up`, taking `up`'s flags; it checks them before stopping
  anything. To move the port or bind without stopping servers, use **Global settings → Listener**.
  **`restart <id>`** restarts one server and leaves the panel up; panel flags are refused there, and so
  is an empty id (`restart "$UNSET"`). It ends with the state it came back in: `running, healthy`, or
  `running, no health check` when nothing checks it.
- **`start <id>`** starts one server, bringing up what it `dependsOn` first, and waits for it to be
  ready, up to its `health.startTimeoutMs`. One that never answers is supervised anyway: `start` exits
  0 with a note that it is unhealthy. `--free-port` frees its port before starting. An entry already
  running says `already running` and exits 0; an unknown id suggests the nearest one (`ls` lists them).
- **`stop <id>`** stops only that server (`already stopped` if it was). With the panel down it still
  stops a **persistent** entry through its own supervisor.
- **`free-port <id>`** asks whatever holds that server's port to stop, from a fresh lookup. A process
  the panel supervises is refused.
- **`--json`** on `start`, `stop`, `restart <id>` and `free-port` prints one document:
  `{ ok, id, workspaceId, status, health }`, plus `already` when there was nothing to do, `dependents`
  after a stop, and the `port` and pids `free-port` acted on. A refusal prints `ok: false` with `error`
  and, when the panel gave one, `code`, and exits 1. `status` and `health` are missing when nothing could
  read them, and `health` stays `unknown` for a server with no port. A bare `restart` takes no `--json`.

## Accounts

```bash
home-hosted account create admin                  # a new account; the secret is printed once
home-hosted account create monitor --scope read   # a monitor that cannot start or change anything
home-hosted account ls                            # ids, labels, scopes — never a secret
home-hosted account edit monitor --disable        # refuse it without deleting it (--enable undoes it)
home-hosted account edit admin --no-two-step       # lost the phone and the recovery codes
home-hosted account edit agent --servers gateway  # only this server's control and logs
home-hosted account grant agents --scope admin --for 1h  # extra scopes that end by themselves (--end: now)
home-hosted account secret admin                  # prompts, or HHOSTED_SECRET=… for a script
home-hosted account revoke monitor                # immediately; its sessions end too
home-hosted account reset admin                   # the recovery path when you are locked out
home-hosted account shared --create               # one account for every agent on this machine
home-hosted account disable-auth                  # the guard off; the accounts are kept
home-hosted account enable-auth                   # and back on
```

An **account** is one credential: its id and secret both sign in to the panel and authenticate the API
as `Authorization: Bearer <id>:<secret>`. Only a hash is stored, so the secret is shown once
(`HHOSTED_SECRET` sets your own on `create`). `--label` names it for people; `--json` prints the id and
secret as one document.

`--scope` takes a comma-separated subset of `read`, `logs`, `lifecycle`, `config`, `proxy`, `apps`, `admin`
(default: all on creation; explicit empty values are refused). `-w/--workspace` limits the account to
some workspaces, and `--servers` limits direct starts, stops, restarts and deploys, and reading logs and usage history, to the ids named.
`account edit --servers ""` lifts that limit; `--servers -` allows no server at all. What each scope and
limit covers, and does not:
[SECURITY.md](./SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something).

`revoke` refuses the last account that can sign in. `reset` is what to run when you cannot sign in at
all: on the machine that runs the panel, it writes a fresh generated secret and prints it
(`HHOSTED_SECRET` sets your own, held to the same length rule as `account secret`). With no id it picks
an `admin` account, never a read-only one, and an account it resets is enabled again, without two-step sign-in. `--json` on
`create`, `ls`, `edit`, `revoke`, `reset` and `shared` prints one document.

**`account shared`** is one account, `agents`, for every agent and tool you run on this machine, so
none of them makes its own:

```bash
home-hosted account shared                        # its state, scopes and local address — never the secret
home-hosted account shared --create               # asks first; every scope but admin, unless --scope says otherwise
home-hosted account shared --rotate               # a fresh secret; copies of the old one stop working
home-hosted account shared --header http://127.0.0.1:3999 | curl -q --noproxy '*' -sS -H @- http://127.0.0.1:3999/api/state
```

- `--create` grants `read`, `logs`, `lifecycle`, `config` and `proxy`, so agents can install a server and
  publish it. `config` runs commands as you; for less, pass `--scope read,logs,lifecycle`. With `-w`,
  `proxy` is left out, because it covers the whole panel. An account made earlier keeps its scopes:
  `account edit agents --scope read,logs,lifecycle,config,proxy` gives it these.
- `--create` and `--rotate` ask first; without a terminal they need `--yes`. Neither prints the secret.
  Creating it again changes nothing, and `--scope` on an existing one is refused: use `account edit agents`.
- `--header <url>` is the only way to read the secret. It writes to a pipe only, never a terminal or a
  file, and only when this home's own panel is answering at that URL, so another program that took its
  port is not handed the credential.
- `--rotate` refuses an `agents` account that has `admin` and whose secret is not kept here, or that is
  the only way to sign in: it may be your own.
- `-w` must name a workspace when given; leave it out for every workspace.
- The state is `ready`, `none`, `unheld` (the account was made another way, so its secret is not
  here, or others can read the file), `stale` (its secret changed elsewhere) or `disabled`. `--json`
  prints it with `changed`, `file`, the scopes and, while the panel answers, `url`.
- `account revoke agents` ends it for every agent. Where it is kept, and who can use it:
  [SECURITY.md](./SECURITY.md#agent-access).

For a script, make an account with only what it needs, and keep the printed secret:

```bash
home-hosted account create deploy-hook --scope lifecycle -w media
curl -H "Authorization: Bearer deploy-hook:$SECRET" http://127.0.0.1:3999/api/state   # <id>:<secret>
```

Accounts are managed only from a signed-in session with `admin` or this CLI, never with a bearer header.
A script's account can sign in to the UI too, with the same scopes: revoke one whose secret may have leaked.

## Declaring servers

```bash
home-hosted add web --port 4000 -- node server.js            # everything after -- is the command
home-hosted add api --cwd ./api --autostart -- pnpm start    # --cwd relative to --project
home-hosted add db -w media --persistent -- ./start-db.sh
home-hosted add app --secret-env DATABASE_URL,API_KEY -- node app.js   # declares the names only
home-hosted add web --set env.NODE_ENV=production --set health.mode=http -- node server.js
home-hosted ls                                               # ID STATUS PORT COMMAND
home-hosted ls -w media --json
home-hosted ls --all                                         # every workspace, with a WORKSPACE column
home-hosted ls --port 4000                                   # who declares the port, and what listens on it
home-hosted show web                                         # the whole declaration, and its live state
home-hosted show web --events 20                             # what happened to it, newest last
home-hosted edit web --set port=4001 --set env.LOG=debug     # any field; one key of env, the rest kept
home-hosted edit web --deploy-step 'git pull' --deploy-step 'pnpm install' --deploy-step 'pnpm build'
home-hosted edit web --unset env.LOG --set health.http.path=/healthz
home-hosted edit web --patch changes.json                    # or --patch - for stdin; --dry-run to check
home-hosted rm web                                           # stops it, then removes it (asks; --yes)
```

`ls` prints one word of status: `unhealthy` is a process that runs but fails its health check. Its last
line names the other workspaces and how many servers each has. In `--json` a row also carries
`workspaceId`, `health`, `url`, `pid`, `lastError` (one line), `restartRequired`, and `attention: true`
where it applies; there `status` stays the process state. The live fields are `null` with the panel
down. `otherWorkspaces` lists `{ id, servers, running, needingAttention }`, and is left out when it
cannot be read. `ls --all --json` answers `workspace: null`. With the panel down, a workspace that
cannot be read is named on stderr (and in `unreadableWorkspaces`), the rest is printed, and the exit
code is 1.

`ls --port <n>` keeps the servers that declare that port, in every workspace, and adds `port: { number,
listening, pids, owners }`. It only looks; `free-port <id>` is what frees one. `owners` names the pids
this panel supervises, or that belong to the panel itself. `listening` with no `pids` means the port is
in use but this user may not see by whom (another user's process, or a docker-published port).

With the panel up, `add` and `ls` go through it, with the same validation as **➕ Add server**. With it
down they read and write the workspace's `servers.config.json` directly; `ls` then shows no status. An
added entry is **not started**, `autostart` or not — run `start <id>`. An id the workspace already has
is refused, and `add` never creates a workspace. An id is lowercase letters, digits, `-` and `_`,
starting with a letter or digit. The command is a program, not a shell line: `-- node server.js`, not
`-- "node server.js"` (`add` warns about a space in it). `--secret-env NAME` (repeatable, or
comma-separated) declares a secret's name, so `secret set` works straight after.

`show` starts with the live half: why it failed, its health, how long it has been up, its last crash, and
whether it still runs with older settings. Its last few events follow the declaration. `--events <n>`
reads that many from the workspace's history file instead, with the panel up or down, and adds a
top-level `events` to `--json` (`{ serverId, ts, type, detail, runtimeMs?, outcome?, actor? }`, newest
last). The `detail` of a `start` is always empty: older releases recorded secrets there.

`edit` reaches **every field** of an entry ([SERVERS.md](./SERVERS.md)) and checks the change against
the same schema as `PATCH /api/servers/:id`:

- `--set key=value` takes a dotted key. A value that reads as JSON (`8080`, `true`, `null`, `["a"]`,
  `{"x":1}`) is parsed, and anything else is text. A field that wants text keeps what you typed, so
  `env.PORT=8080` is the string `"8080"`.
- `--set env.X=…` and `--unset env.X` change that one key and keep the rest. `restart`, `health` and
  `stop` merge key by key, and `--unset health.http.path` puts that key back to its default. A list
  (`args`, `dependsOn`) is set whole: `--set 'args=["server.js"]'`. `--unset env` or `--unset args`
  empties it.
- `--patch` takes a JSON object of fields, the same body the API takes.
- `--deploy-step` (also on `add`) takes one [deploy](#deploying) step as a command line. Repeat it in
  order: together they are the whole list, replacing the old one with its `cwd`s and timeouts, while
  `deploy.restart` and `deploy.secretEnv` stay. Quotes group words and nothing is expanded, because no
  shell runs a step: `&&`, `>` or `X=1 cmd` is refused. When you need a shell, ask for one:
  `--deploy-step "sh -c 'a && b'"`. It combines with `--set deploy.restart=false`, but not with a second
  list of steps in `--set` or `--patch`.
- `add` takes `--set` and `--patch` too, over its own flags. The id cannot change.

A running process keeps its old settings until `restart`; `edit` says whether this change needs one.
With the panel down, `show` and `edit` use the config file. `rm` also works with the panel down, except
for a `persistent` entry, which may still be running without it. `rm` keeps the log files.

## Secret environment

Only a secret's **name** goes in an entry, in `secretEnv`; the value lives in the workspace's secrets
file. Declare the name first (`add … --secret-env NAME`, the panel's form, or `--declare` below), then:

```bash
home-hosted secret set app DATABASE_URL          # prompts without echo
printf '%s\n' "$DATABASE_URL" | home-hosted secret set app DATABASE_URL --stdin
home-hosted secret set app API_KEY --declare     # a new name: declares it and stores the value
home-hosted secret ls app                        # the names, and which have a value
home-hosted secret unset app DATABASE_URL
```

- The id can be a server or a **job** ([JOBS.md](./JOBS.md#a-jobs-secret-environment)). It resolves to
  a server first; a server and a job sharing an id keep separate values, and `ls --json` names which
  one answered.
- `set` refuses an undeclared name **before** it asks for a value, because it is usually a typo; the
  refusal prints the `--declare` command to use when it is not. A blank value is refused (use `unset`).
- The prompt takes one line. Pipe a value of several lines, such as a key file, in with `--stdin`.
- `--declare` adds the name to the entry's `secretEnv` and stores the value in one step, with the panel up or down.
  When the value cannot be stored, the name is taken out again.
- `set --json` and `unset --json` print `{ server|job, workspace, name, stored }`; `stored` is `true` after
  `set`, and `nameAdded` is `true` when `--declare` added the name.
- **A running server keeps the values it was started with.** `set` and `unset` then print the `restart`
  command to run; in `--json`, `restartRequired: true` with `restartCommand`. A job reads its secrets at
  each run, so it needs nothing.
- **No command prints a value** — not `ls`, not `--json`, not an error.
- `add` and `edit` warn when a variable set in plain `env` is named like a secret (`*_TOKEN`,
  `*_PASSWORD`, `*_SECRET`, `*_API_KEY`, `*_PRIVATE_KEY`, …) and print the commands that move it. They
  never refuse it. The name is all they judge by; a value that is only a `${VAR}` reference is ignored.
- With the panel down the file is written directly, and the next start reads it.

## Deploying

`deploy` runs an entry's `deploy` steps ([SERVERS.md](./SERVERS.md#deploying)), restarts it, and
**waits until the new process is healthy**. It exits 1 if a step fails, the restart is refused, or the
server crashes, is stopped or does not get healthy in time.

```bash
home-hosted deploy web              # every step, a restart, then healthy
home-hosted deploy web --no-wait    # return once the restart was started
home-hosted deploy web --json       # { server, ok, deployed, restart, status?, health?, error? }
home-hosted deploy-hook web --create  # deploy whenever its repository is pushed to
```

- **Healthy** is the entry's own health check. With the check off, its port must answer; with no port, it
  must stay up for a second.
- **How long:** each step has its own `timeoutMs`. The wait after them is the entry's
  `health.startTimeoutMs`, plus the time an http check needs to call a server unhealthy.
- **The steps and the server are separate results.** When the server does not come up, the message says
  that the steps succeeded, and with `--json` `deployed` is `true` while `ok` is `false`. A failed step
  prints no document, only the reason on stderr.
- **A failed step prints why:** its number, its command, its exit code or timeout, and
  [its last lines](./SERVERS.md#when-a-step-fails), each after a `|`. A panel older than the CLI sends only
  the number and the exit code; `logs <id>` has the rest.
- **With [`deploy.undo`](./SERVERS.md#undoing-a-bad-deploy) steps** a deploy that goes wrong is taken back; the command
  says how that went and still exits 1.
- A server that was stopped, or has `deploy.restart` off, is not restarted, so there is nothing to wait
  for and the command exits 0. A panel older than the CLI does not report its restart: the command says
  so instead of waiting.

With the panel down it runs the same steps (`--json` is then `{ server, ok, failedStep?, error?, failure?, durationMs }`, with `failure` as in [API.md](./API.md#a-failed-deploy-step)), records the deploy in the
[audit log](SECURITY.md#who-changed-what) and says nothing was restarted. A workspace that is no longer
declared is refused, even with its files still on disk.

## Jobs

What a job is and how its schedule behaves: [JOBS.md](./JOBS.md).

```bash
home-hosted job add cleanup -- ./cleanup.sh        # manual only
home-hosted job run cleanup
home-hosted job add nightly-backup --schedule "0 3 * * *" -- ./backup.sh   # --set/--patch for any other field
home-hosted job edit nightly-backup --set timeoutSeconds=1800 --set env.TARGET=s3
home-hosted job rm nightly-backup               # stops a run in flight, then removes it (asks; --yes)
home-hosted job ls                              # id, expression, NEXT run, LAST outcome and duration, state
home-hosted job ls --json                       # { jobs: [...] } — the same rows as GET /api/jobs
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

`job run` prints the outcome rather than streaming output (that goes to the job's log). It is refused
while a run is already in flight (`JOB_RUNNING`), and every `job` command needs a running panel. `NEXT`
reads `never` for an expression that cannot come due, and `—` for a disabled or broken job. `log
--follow --json` prints one `{ job, line }` object per line. `log` reads the last 5000 lines at most, so
`--lines` stops there and `--search` looks no further. `ls` lists services only.

## Workspaces

```bash
home-hosted workspace ls                        # id, label, running/declared (the file only, with the panel down)
home-hosted workspace add media --label "Media"
home-hosted workspace rename media "Media box"
home-hosted workspace rm media                  # stops its servers, deletes its config, secrets and logs (asks; --yes)
```

Everything but `ls` needs a running panel. Every other command picks a workspace with `-w <id>`.

`show` and `job runs` only read, so they also take the `<workspace>/<id>` that `status` prints
(`home-hosted show media/jellyfin`); a different `-w` beside it is refused. Every command that changes
something takes a plain id and prints the `-w` form to paste. An unknown id names the workspace that
does declare it.

## Reverse proxy

What a route is, and what the engine does: [REVERSE_PROXY.md](./REVERSE_PROXY.md).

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

Every `proxy` command needs a running panel and has its rules: a public hostname needs the e-mail, and
`--panel` (the panel itself as the target) needs authentication and your own secret. **A route
is open to everyone** until you add [`--sign-in` or `--networks`](./REVERSE_PROXY.md#who-may-open-an-app). A change takes effect at once.

<details>
<summary>Details for scripts</summary>

- **Saved is not applied.** When the engine does not take a change (it is not installed, a port is
  busy), the change stays saved, the reason is on stderr (`applyError` in the `--json` document) and the
  exit code is 1. Fix the cause, then `proxy on` tries again.
- `add`, `edit`, `enable` and `disable --json` print `{ route }`, the same row as `ls --json` and
  `GET /api/proxy`; `on`, `off`, `install` and `status --json` print the engine's side.
- `edit --server <id>` without `-w` keeps the route's workspace; `add` takes the default one.
- `install` is refused while the engine runs: `proxy off`, `proxy install`, `proxy on`. `--tag <version>`
  picks a release.
- The table is read again right before each write. Two changes in the same instant still end with the last
  one, as with `PATCH /api/proxy`.
- DNS-01, uploaded certificates, staging and `upstreamSkipVerify` are set in the UI or the API; `edit`
  keeps them, except that a new target clears `upstreamSkipVerify`: its certificate is verified again.

</details>

## Undoing a config change

```bash
home-hosted history ls                 # servers, jobs and settings of the default workspace, newest first; -w <workspace>
home-hosted history ls --panel         # the panel-wide settings and the reverse proxy
home-hosted history undo mb1x2c9f3a21  # asks first; --yes. Add -w or --panel as for ls
```

Each change shows who made it and every value before and after. **Undo takes back only that change**, and
later changes to other settings stay. It is refused when the same setting changed again since. An undo is a
change too, so undoing it redoes the first one. Both UIs have the same list in their settings pages.

- Undoing an added server or job stops and removes it. Bringing back a removed one puts it at the end of
  the list, does not start it, and does not return its secret values, logs or files: `undo` names the
  secrets to set again.
- The last 200 changes of each workspace and of the panel are kept, in `.logs/config-changes.ndjson` beside
  the config (0600). A value stays there after you change it. The list hides webhook headers and what
  looks like a secret by its name: `env` values, `--token x` in `args`, a password in a URL. That is a
  guess, so declare secrets in `secretEnv`.
- What makes no difference to the panel is left in the file, and `undo` names it: a value that is the
  default anyway, the order of a list of servers, or a key this release does not use.
- An edit to a config file is recorded while the panel runs, not while it is stopped.
- Accounts, secrets, certificates and workspaces (adding, renaming, removing) have no undo.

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

When the live panel reports `authRequired: false`, `status` replaces the login hint with
`access` beside the URL: `/api on direct loopback: no credential needed`. This does not grant
remote access or remove session requirements on account operations. `status --json` omits
`authRequired` if the live setting is unknown. The CLI reads this flag in the authenticated
health check and falls back to the session endpoint on older panels. The same check supplies the
live default workspace for the log directory. Older panels fall back to the local registry.

With the [update check](#hearing-about-a-new-release) on, `status` adds an `update` row when a newer
release is out, and `status --json` carries `update`. It reads the panel's last answer and never makes a
request itself.

When the panel answers, `status` also shows how to list services. In JSON, `inventory.api` is
the path to read on your authorised origin (`GET /api/state` lists visible workspaces and their
servers). `inventory.spec` points to the OpenAPI contract. `inventory.cliAccess` is `owner`:
local `ls` and `show` do not use an account’s limits.

A server whose process runs but whose health check fails reads `unhealthy`, with what the check found.
The panel being up is what `status` answers, so it exits 0 even when a server needs attention.

With the panel answering, `status --json` starts with:

- `entries`: every server of every workspace, `{ workspaceId, id, status, health }`, plus
  `attention: true`, `lastError` (one line, at most 200 characters: the last error, or what the failing
  health check found) and `unhealthySince` where they apply. `status` keeps the process state, so an
  unhealthy server reads `running` with `health: "unhealthy"`.
- `problems`: `{ kind, workspaceId, id?, message }` for what is wrong besides the servers: `config` or
  `jobs-file` (a file the panel cannot apply), `orphan` (a process no entry declares any more),
  `job-broken` and `job-failed` (a job's last run failed, timed out or could not start).

A key the running panel cannot answer is left out, never sent as an empty list: an older panel sends
`entries` without `health`, and no `problems`.

`status --json` always carries `running` and `liveness`:

| `liveness` | Means |
| --- | --- |
| `live` | the recorded pid is this panel |
| `unknown` | the pid is alive but the platform will not report its start time — counted as running |
| `gone` | nothing is running |
| `recycled` | the OS gave the recorded pid to another process; nothing is signalled |

- `running: true` with `"answering": false` means the process exists but does not respond.
- With the panel not running, `exitedCleanly: true` (with `lastStopAt`) means someone ran `down`;
  `false` means it died. A running panel sends no `exitedCleanly`.
- `answeringWithoutRecord`: `run.json` is missing but this home's panel answers on the configured port;
  `down` refuses rather than guess what to stop. `portTakenByOther`: something else holds the port;
  `down` has nothing to stop, and `up` needs another `--port`.
- `down` asks the panel to stop over its authenticated HTTP channel first. Before sending a
  fallback signal, it checks the process start time again. If it cannot verify the original
  process, it refuses the signal. A replacement panel keeps its own runtime record.
- With the panel stopped or dead, persistent entries still running are listed (`persistentRunning`).
  `survivors` lists every server that outlived it, `{ workspaceId, id, pid, persistent, verified }`: a
  panel ended by `kill -9` leaves its ordinary servers running too. `verified: false` means the pid could
  not be confirmed as that server (always so on Windows for one that is not persistent). `status` only
  reports them.

## When something is wrong

```bash
home-hosted doctor          # what is wrong, and the command or action that fixes each
home-hosted doctor --all    # the passed checks too
home-hosted doctor --json   # { ok, checks: [{ id, status, title, detail?, fix?, workspace?, server? }] }
```

`doctor` only reads: it creates, starts, stops and repairs nothing, and prints no secret. It works
with the panel up or down, and takes about five seconds at most. Each check ends as `ok`, `warning`,
`problem` or `could not check` (`status` in JSON: `ok`, `warning`, `problem`, `unchecked`). It exits 1
when there is a problem, and 0 otherwise.

| `id` starts with | Looks at |
| --- | --- |
| `state.` | the state folder exists, is writable, and (Linux, macOS) it and the secret files are owner-only |
| `config.` | every config file parses, with its warnings, pending migrations, broken jobs and unknown names |
| `panel.` | running and answering, a stale `run.json`, its version, who holds its port |
| `boot.` | a [boot service](#starting-at-boot) is installed and enabled, whoever wrote it |
| `servers.` | commands and working directories of enabled entries, shared ports, `dependsOn`, `secretEnv` names with no value; with the panel up, what needs attention |
| `disk.` | each watched disk against your own threshold (**Global settings → Host vitals**) |
| `backups.` | switched off, no archive, older than two schedule intervals, a failed run or off-site copy |
| `access.` | a first-run or short secret on a panel other machines can reach |
| `proxy.` | with the proxy on: the engine, expiring certificates, whether each public hostname resolves here |
| `ddns.` | with the panel up: each record's last error |

- A hostname is compared with this machine's addresses and with the public address dynamic DNS
  detected. Without one, a name that resolves elsewhere is `could not check`, as is a lookup no name
  server answered. `doctor` asks no other service.
- Commands are looked up on the `PATH` of the shell running `doctor`, unless the panel already runs
  the entry.
- With the panel down, a relative `cwd` needs `--project <dir>` or a `run.json` left behind.

## Coming from pm2 or compose

`import` **prints a plan and writes nothing** until you pass `--confirm` (`--dry-run` never writes).

```bash
home-hosted import pm2 ecosystem.config.json            # the plan
home-hosted import pm2 ecosystem.config.json --confirm  # and write it
home-hosted import compose docker-compose.yml --id stack --confirm
```

**pm2** — each `apps[]` element becomes one entry; `--env <name>` lays each app's `env_<name>` block
over its `env`, as pm2 does (a name no app declares is refused):

| pm2 | becomes |
| --- | --- |
| `name` | `id` (slugified; two names that land on one id are refused) |
| `script`, `interpreter` | `command` (the interpreter, default `node`) and `args[0]` (the script) |
| `args` | the rest of `args`, split on whitespace — a quoted argument is reported, not guessed |
| `cwd`, `env` | `cwd`, `env` |
| `env` whose name reads as a secret (`API_KEY`, `*_TOKEN`, …) | `secretEnv`; the value goes to the workspace's secrets file |
| `autorestart`, `max_restarts` | `restart.enabled`, `restart.maxRetries` |
| `max_memory_restart` | `resources.maxRssBytes` (`200M`, `1G`, or bytes) |
| `watch`, `cron_restart`, cluster `instances` | **not carried** — each is reported by name |

A `.js`/`.mjs`/`.cjs` ecosystem is code, so reading it means running it: pass `--allow-js` or export
JSON.

**compose** — one entry per stack, running `docker compose -f <file> up`; `--id` names it (default:
the file's directory name). A flag that belongs to the other kind (`--env`/`--allow-js` on compose,
`--id` on pm2) is refused.

Nothing is started: `home-hosted start <id>` when you are ready.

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

`logs` reads files directly, so it works when the panel is wedged. An id the workspace does not
declare is refused with a suggestion, and an empty or malformed one is refused outright.

- **`--search <text>`** keeps the lines that contain the text, in any case. **`--stream`** keeps
  `stdout`, `stderr` or `system` (what the panel noted, such as an exit code). **`--since`** takes an age
  (`30m`, `2h`, `3d`) or an ISO date, in local time unless it has an offset.
- Filters read the whole log, rotations included, and **then** keep the last `--lines`: 50 matches, not the
  matches among 50 lines. With `--json`, a filtered answer adds `matched`, how many lines matched in all;
  `lines` stays the stored rows.
- `--timestamps` puts the date and time before each line. `--follow` applies `--search` and `--stream`
  and refuses `--since`.
- **`--all`** reads every server's and job's log, in every workspace or the one `-w` names, and prints the
  newest lines in the order they were written, each with its time and `<workspace>/<id>`. It reads the last
  100,000 lines of each log and takes every filter, but not `--follow`.
- The panel's console is plain text: it takes `--search` and refuses the other filters.

In `usage`, a stopped server shows a dash, never `0`, and `STARTS` counts start events over the
history window — a flapping server climbs even while its CPU looks idle.

`usage <id>` prints that server's [recorded history](./SERVERS.md#cpu-and-memory-history): a sparkline
each for CPU and memory (`·` is a time with no reading) and at most about 24 rows with their starts,
exits and crashes. `--since` takes an age or an ISO date, 7 days back at most (default `24h`); `-w` or
`<workspace>/<id>` picks the workspace, and `--json` prints every recorded point. It needs a running panel.

## Backups, UIs and temperature

- **`backup`** — `list`, `create`, `restore`, `test`, `copy`, `password`, all with the panel stopped too:
  [BACKUPS.md](./BACKUPS.md). `list` also says how each archive's off-site copy went; with the panel
  stopped, `create` and `copy` wait for that copy. `test` says what an archive would not bring back, and exits 1 if anything.
- **`ui-switch`** installs a UI from a release asset (`--repo`, `--tag`, `--asset`, `--list`) or a zip
  (`--file <path|url>`). **`ui-update`** follows the installed UI's releases (`--check` only reports).
  Both read `--token`, `GITHUB_TOKEN` or `GH_TOKEN` for GitHub. **`ui-revert`** goes back to the stock UI.
  Building one: [UI_CREATION.md](./UI_CREATION.md).
- **`setup-temp`** sets up CPU temperature where the OS exposes none (`--wsl` on WSL2, `--clear` to
  stop): [SERVERS.md](./SERVERS.md#cpu-temperature-where-the-os-exposes-none).
- **`init`** scaffolds a project that keeps its state in the repo (`--dir`, `--name`, `--pm`,
  `--no-install`, `-y`).

## Teaching the agents on this machine

A **skill** teaches an agent when to use the panel. **MCP** gives it tools. The skill prefers
enrolled tools and also covers the local owner CLI and the HTTPS API.

### `skills`

`skills` writes the Agent Skills folder (`agentskills.io`) that tells a coding agent what
`home-hosted` is and how to drive it locally or over HTTPS. Running it twice changes nothing.
**The skill is guidance: it does not restrict a shell** ([agent access](./SECURITY.md#agent-access)), and
neither does `mcp --scope`. A trusted local operator needs no API account.

```bash
home-hosted skills                          # ~/.agents/skills and ~/.claude/skills
home-hosted skills --dir ~/my-harness/skills   # a directory of your own, kept current
home-hosted skills export ./out             # one untracked copy: ./out/home-hosted/SKILL.md
home-hosted skills export -                 # print it, e.g. into an agent's memory
home-hosted skills status                   # every root, and whether it is current
home-hosted skills uninstall                # every root that has it, --dir ones included
```

- **Roots.** Use `--target agents` for `~/.agents/skills` or `--target claude` for `~/.claude/skills`.
  A bare `skills` writes both. For other clients, pass their skills directory with `--dir`.
- **Your own directories.** `--dir <path>` writes `<path>/home-hosted/SKILL.md` and records the path
  in this home's `.hh/agent-skills.json`, so `up` refreshes it and `uninstall` removes it. `export`
  writes the same file once and records nothing.
- `update` rewrites the skill only where it is installed; `status` writes nothing; `uninstall`
  removes it from every root that has it (or the ones named). Only `SKILL.md` is removed: anything
  else in the folder, and the target of a symlinked folder, stays. `--json` prints one document.
- **Every command in the skill reaches this panel**: the skill defines a `hh` shell function once
  with this panel's exact invocation. It uses `hh` when the first `hh` on `PATH` is home-hosted's,
  otherwise this Node and this package by absolute path, plus `--home` when the panel lives outside
  `~/.home-hosted`. Run `skills` from the install and home the agents should use.
- **`up` keeps it current.** The panel process refreshes an installed skill that is not what its
  release writes (an upgrade, a moved install, a hand edit), whether `up` or a service started it.
  It never installs one, never downgrades one a newer release wrote, and leaves alone a skill that
  points at another home, so a second panel such as a dev checkout cannot take it over. `up` prints
  one `note` while a default root has no skill.

### `mcp`

`mcp` is a [Model Context Protocol](https://modelcontextprotocol.io) server over stdio, for an AI tool
that launches its servers as a subprocess. Register it with the entry `--print-config` prints:

```bash
home-hosted mcp --print-config --scope read,logs  # {"mcpServers": {"home-hosted": {"command": …, "args": […]}}}
home-hosted mcp --print-config --scope read,lifecycle
```

The server is the same for every client; `--client` only chooses the format of the entry:

| `--client` | what it prints | goes into |
| --- | --- | --- |
| `json` *(default)* | the `mcpServers` block — the emergent cross-client convention | Cursor, VS Code, Gemini CLI, Claude Desktop, a `.mcp.json` |
| `claude` | the same block, plus the one `claude mcp add-json` command that adds it | `.mcp.json` in a project, or Claude Code's own config |
| `codex` | a `[mcp_servers.home-hosted]` TOML table | `~/.codex/config.toml` (or a project's `.codex/config.toml`) |

The entry names this Node and this package by absolute path, because a client spawns the bridge with its
own `PATH` and, on Windows, no shell. Start with `--scope read,logs` and add `lifecycle` once the tools do what you
expect.

- **Discovery** recommends tools in the current scope. Start with `list_workspaces` and pass the
  chosen workspace explicitly. Call `list_servers` once per workspace; rows include the resolved
  `workspaceId` when available. With `logs` alone, supply the workspace and id yourself.
- **Tools:** `list_workspaces`, `list_servers`, `get_server`, `server_history`, `server_usage`, `server_logs`, `search_logs`,
  `start_server` (optional `freePort` after start authorization), `stop_server`, `restart_server`, `snooze_server`,
  `free_port`, `deploy_server`, `add_server`, `update_server`, `remove_server`, `config_history`, `undo_config_change`, `list_jobs`, `add_job`,
  `update_job`, `remove_job`, `run_job`, `job_log`, `list_proxy_routes`, `add_proxy_route`, `update_proxy_route`,
  `remove_proxy_route`, `list_backups`, `create_backup`, `test_backup`. Each one runs the matching `/api` route, so its validation, refusals and
  history are the API's. `update_server` and `update_job` merge `env` key by key (`null` removes a
  variable), and `update_server` answers `restartRequired`, the panel's own verdict: restart only when
  it is `true`, never on every change. The tool distinguishes requested recovery behaviour from
  routine repair. It asks for explicit approval before changing autostart or persistence.
  The four add and update tools put a warning in `warnings` when an `env` they were given names a secret.
- **Undo.** `config_history` lists what changed in a workspace's servers, jobs and settings, and
  `undo_config_change` takes one change back, as [`history`](#undoing-a-config-change) does. The
  panel-wide settings have no MCP tools.
- **Proxy routes** need the `proxy` scope to change. The tools add, change and remove single routes; switching
  the proxy on, its ports, certificates and a route to the panel itself stay with you.
- **Backups.** An agent can take an unencrypted backup and test one. There is no restore or delete tool, and
  an encrypted archive's password never goes through a tool: test that one with [`backup test`](./BACKUPS.md#testing-an-archive).
- **Wait for readiness.** `start_server` and `restart_server` take `waitSeconds` (1 to 50; many clients
  drop a request at 60). The answer says `ready`, `running` (no health check, so nothing confirms it
  serves), `starting`, or what went wrong with the last error. Still starting is not an error.
- **Verify the result.** Without `waitSeconds`, start and restart acknowledge the request, not readiness.
  After them, or after a deploy, check `get_server` for status and health. A deploy can succeed even if
  its restart is refused; its answer says so in `restart.outcome`. `stop_server` names dependents still running. After `run_job`, match the
  returned `runId` to `last.runId` in `list_jobs` before reporting `last.outcome`.
- **Verify the listener before using `free_port` or `freePort`.** Either can kill an unrelated
  process or stop a Docker container. A later startup failure does not undo the release.
- **Output is marked as untrusted.** What a server or job printed (`server_logs`, `job_log`, a failed step's last
  lines in `deploy_server`, and the crash stderr in `get_server` and a failed wait) comes between a `BEGIN` and an `END UNTRUSTED OUTPUT` line that
  name its source and share a random marker, new in every answer, so a log line cannot end the block.
  Terminal control sequences are removed. In structured content, `lastStderr` stays a list of strings and
  the two lines are its first and last items.
- **Search the logs.** `server_logs` takes `search`, `stream` (`stdout`, `stderr`, `system`) and `after`,
  the cursor an earlier answer ended with, to read only what is new. These read the kept log files. With
  `logs.persist` off they filter the lines still in memory, and the answer says so.
- `server_history` is what happened to a server in the panel's rolling window — uptime, restarts,
  crashes, and the last events with who caused each. It leaves out the event's `detail`, because a
  `start` event records the command line; `server_logs` answers *what it printed*.
- `server_usage` is [its CPU and memory history](./SERVERS.md#cpu-and-memory-history): the range, the
  first quarter against the last, and at most 24 points.
- **Best-effort call log.** The panel appends one line per dispatched `tools/call` to
  `.hh/.logs/mcp-calls.ndjson` (0600, rotated at 5 MiB): when, which channel (`token`, `cookie`, `local`, or
  `unarmed` when authentication is off), the account id, the tool, the workspace and id it named, how it
  ended and how long it took. No argument payloads or answers. A refusal can leave a line here even
  when there is no server history event. A failure to log does not fail the call.
- **Scopes.** On this machine it acts with every scope, like the rest of the CLI. `--scope` narrows
  it (`logs` for just server and job output; `read` also includes logs; `lifecycle`, `config` for writes).
  An explicit empty scope is refused; omit the flag for full access.
- **The panel can be down.** The bridge forwards each message to the running panel and finds it again
  after a restart. While it is down the server still answers discovery and `tools/list`, and a tool
  call says how to start it, so the client does not mark the server broken.
- Both protocol eras: `2026-07-28` (`server/discover`, stateless) and `2024-11-05` … `2025-11-25`
  (`initialize`).
- **Another machine, or no subprocess:** point the client at `POST /api/mcp` with an account's bearer
  credential ([API.md](./API.md#mcp)).

## Starting at boot

```bash
home-hosted service install           # this account: systemd --user, a LaunchAgent, a logon task
home-hosted service install --startup # Windows only: a Startup-folder .cmd — needs no administrator
home-hosted service install --system  # the machine, at boot (sudo / an administrator)
home-hosted service install --print   # the unit on stdout, nothing written or run
home-hosted service status            # whether it is installed, and what the manager says
home-hosted service uninstall         # stop it, unregister it, remove the file
```

The unit runs `up --foreground` with absolute paths, this home and project, and the installing shell's
`PATH`. It is named `home-hosted` for the default home and `home-hosted-<8 hex>` for any other.

For a project dependency, run `pnpm exec home-hosted --home ./state service install` from the
project root. The service follows the project's or workspace's `node_modules/home-hosted` link
on each start, so dependency upgrades at the same location keep working. Moving the project or
removing the installed Node executable still requires a reinstall.

If an older service points into a versioned `.pnpm` directory, run `service uninstall` and
`service install` once with the updated CLI, using the same home, project and scope.

- **Only the panel is signalled on stop**, so persistent entries keep running, as on `down`.
- **It restarts only after a failure.** After `down` the panel stays down until the next boot or
  `systemctl start`.
- **A Linux user service** waits for a login after a reboot; `loginctl enable-linger <you>` removes
  the wait.
- **On Windows, registering any scheduled task needs an administrator.** Without one, use `--startup`:
  it starts at logon and has **no restart policy**.
- **It does not take over a panel you started with `up`.** `install` is refused while this home's panel
  runs: run `down`, then `service install`, which starts it again under the service. `down` stops your
  servers, and the new panel starts the ones marked `autostart`; persistent ones keep running.
  `--startup` starts nothing until the next logon, so it installs beside a running panel.
- An install over an existing unit is refused. `status` and `uninstall` act only on a file this
  command wrote; anything else is reported and left alone.
- `status` and `doctor` also recognise an entry another tool wrote, such as the DSH plugin's, when its
  command runs `up` with this home (`--home` or `HHOSTED_HOME`), and a panel that runs as an `autostart`
  server of another one, found by its port in that panel's config.
- **Inside a container, `install` refuses** — a boot entry there is never seen by the host. Use the
  container's restart policy (`--restart unless-stopped`) instead; `status` says so too.

## Upgrading

```bash
home-hosted migrate --dry-run   # what would change, writes nothing
home-hosted migrate             # asks once before any schema step, keeps a .bak beside each file
```

`-y/--yes` (or `HHOSTED_MIGRATE=allow`) applies without asking. A job still declared in
`servers.config.json` moves to `jobs.config.json` with every field a job has; anything else it carried (a
`port`, a health check) is named and left in the `.bak`. A newer release always reads an older
config, and keys it does not know are kept and reported, never reset. A config it cannot read — a
wrong value, a duplicate id, a newer schema — stops `up` with the exact problem instead of starting
with defaults. A hand-written `servers.config.json` with no `meta` loads as it is. What each release
needs: the [release notes](https://github.com/NamesMT/home-hosted/releases).

**Coming from 0.6.x:** install the latest 0.7.x and run it once — it moves the state into `.hh/` —
then upgrade.

### Hearing about a new release

Off by default, because it is an outbound request. Switch on **Global settings → Interface → Tell me when
a new release is out** (or `"control": { "updateCheck": true }` in `.hh/settings.json`), and about once a
day the panel reads the public `home-hosted` metadata from `registry.npmjs.org`
([what it sends](./SECURITY.md#the-update-check)).

A newer stable release then shows as a quiet notice in the UI and in `status`, with a link to its release
notes and anything you must do when upgrading. **Nothing is downloaded or installed.** Update the package
the way you installed it, then run `home-hosted restart`. A failed check only shows under that setting.

## For scripts

- A numeric flag must be a whole number (`--port 8000x` is refused, not read as 8000), and a flag a
  command cannot honour is refused rather than ignored.
- Server commands act in the panel's default workspace; `-w/--workspace <id>` picks another.
- `--home <dir>` and `--project <dir>` (or `HHOSTED_HOME`/`HHOSTED_PROJECT`) work on every command;
  hints name the command as you ran it, `--home` included, so they can be pasted.
- `HHOSTED_CLIENT=<name>` labels a script's changes in history and the [audit log](SECURITY.md#who-changed-what).
- Commands that only look — `status`, `doctor`, `logs`, `usage`, `backup list`, a backup plan — never
  create state files.
- A question whose input ends (Ctrl-D) is a **no** for a yes/no question; any other is refused with exit 1.
- `--json` prints **one JSON document on stdout, or nothing**; a refusal goes to stderr, except that
  `start`, `stop`, `restart <id>`, `free-port` and `job run` print it as the document, and so does a `proxy`
  change that was saved but not applied. Branch on the exit
  code first, then the document. The one exception is a stream: `logs --follow --json`
  prints one `{ path, line }` object per line.
- Piping into `head` or `grep -q` exits 0, not with a broken-pipe error, so `set -o pipefail` is safe.
- `start` and `restart <id>` wait until a server with a `port` is **running** (its readiness probe
  passed, bounded by its `health.startTimeoutMs`), so `start web && curl …` works; one without a port
  is watched for a second. A crash on boot exits 1, and so does a server still `starting` when the wait
  ends. **One that came up but never answered its probe exits 0**: the panel supervises it, marked
  unhealthy. To require health, read `health` from `--json`.
- Anything that writes on your behalf without a terminal to ask at — `backup create`/`restore`,
  `import` — prints the plan and **exits 1** unless given `--confirm`, so a cron job without it fails
  loudly. `backup … --json` without `--confirm` is a plan request and exits 0.
- `import` exits **0** when it wrote the plan (`--confirm`) or showed it at a terminal, and **1** when
  any entry is refused or fails to write, or when it ran without a terminal and without `--confirm`.
  With `--json` a plan request exits 0; a refused or failed entry still exits 1.
