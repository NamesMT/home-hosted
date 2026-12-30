# The CLI

`home-hosted <command>`, or `hh <command>` once installed. `home-hosted --help` lists every command and flag;
`home-hosted <command> --help` prints one command's.

| To | Commands |
| --- | --- |
| find local panels and change global settings | [`discover`, `settings`](#local-panels-and-global-settings) |
| run the panel | [`up`, `down`, `restart`, `status`](#the-panel-and-one-server) |
| control one server | [`start`, `stop`, `restart <id>`, `free-port`](#the-panel-and-one-server), [`deploy`](#deploying) |
| see what runs, and why it fails | [`ls`, `show`](#declaring-servers), [`logs`, `usage`, `host`](#logs-and-usage), [`doctor`](#when-something-is-wrong) |
| change servers | [`add`, `edit`, `rm`](#declaring-servers), [`secret`](#secret-environment), [`history`](#undoing-a-config-change), [`import`](#coming-from-pm2-or-compose) |
| schedule commands | [`job`](#jobs) |
| configure alerts and webhooks | [`notify`](#notifications) |
| keep a hostname pointed at home | [`ddns`](#dynamic-dns) |
| publish an app | [`proxy`](#reverse-proxy) |
| manage access | [`account`](#accounts) |
| connect an AI agent | [`skills`, `mcp`](#teaching-the-agents-on-this-machine) |
| look after the panel | [`service`](#starting-at-boot), [`migrate`](#upgrading), [`workspace`](#workspaces), [`backup`, `ui-*`, `setup-temp`, `init`](#backups-uis-and-temperature) |

Rules a script can rely on: [For scripts](#for-scripts). The CLI runs on Node. Bun is experimental
(`bun dist/cli.js up` from a built checkout).

## Local panels and global settings

`hh discover --json` lists running panels registered by this OS user under `~/.home-hosted/panels`
(override with an absolute `HHOSTED_DISCOVERY_DIR` path). Newly installed systemd and launchd services retain the override. Panels register on startup. Older releases and panels
without write access to the registry may be missing. Match the URL or project directory, verify
the Node and CLI paths, then append the command to `panels[i].argv` as separate arguments.

A nested panel may report a `parent` with the launching home, workspace ID and server ID.
Both panels must be discoverable and the child must have started on the entry's configured port.
This is inherited launch context. Verify the current relationship before acting. Bulk stop and
restart previews and `status --upgrade` flag matching entries with `nestedPanel: true`.
Inspect the child separately before disrupting its launcher. An absent hint proves nothing.

```sh
hh settings show --json
hh settings set host.diskUsedPercent=90
hh settings set --set host.diskUsedPercent=90 --set host.tempCelsius=85 --unset backups.offsite
hh settings patch --file changes.json
hh settings tls set --cert ./panel.crt --key ./panel.key
hh settings tls clear --yes
```

These commands return JSON from the running panel's `GET` or `PATCH /api/settings`, and manage the panel's
own HTTPS certificate via `POST`/`DELETE /api/settings/tls` (private keys are read from files, never argv).
Use `--file -` for stdin. Supply only changed fields. Arrays replace the full list, so read
`control.allowedHosts` before changing it. Listener or TLS changes can move the panel to a new URL.

## The panel and one server

| command | what it does |
| --- | --- |
| `up` | starts the panel detached. `--port` and `--host` are saved for the next `up`. `--foreground` stays in this process (systemd, docker); `--print-config` only prints the effective config |
| `down` | stops the panel and every server it started, except [persistent](./SERVERS.md#persistent-entries) ones; `--with-persistent` stops those too |
| `restart` | `down`, then `up` with the same flags, which are checked first |
| `diagnose <id> [--resources] [--json]` | health, active failure onset (`unhealthySince`), health-related panel stops (`stoppedByPanel`), last error, startup dependencies, pending restart fields, exit code or signal and scheduled retry when relevant, up to five live events with actor category and channel, and suggested checks. No config or log dump. Exit 0 means the report was produced. Check `panelAvailable` and `attention` for state. |
| `start <id>` | starts what it depends on, then the server, and waits until it is ready. `--free-port` frees its port first |
| `stop <id>` | stops only that server. With the panel down it can still stop a persistent one. Add `--orphan` to stop an orphaned process left behind by a removed entry |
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

## Bulk actions and maintenance

```bash
home-hosted bulk restart web,api -w default
home-hosted bulk restart web,api -w default --apply
home-hosted bulk maintenance web,api -w default --for 30m --apply
home-hosted bulk maintenance web,api -w default --for off --apply
```

Without `--apply`, inspect the JSON plan. Use distinct ids in one explicit workspace.
A running panel is required. Each invocation checks the current inventory again.
`start` and `restart` visit dependencies first. A stopped dependency must be included.
`stop` reverses the order. Check `dependents` for other services that may lose access.
Restarts happen one server at a time. Running does not guarantee application health.

The first failure or two-minute batch deadline ends the sequence. Check each result.
Completed changes remain in force. `skipped` means no request was sent and `unknown`
means check `status --json` before retrying. A timed-out request may still finish.

Maintenance replaces each selected server's alert snooze. Use minutes, hours or days
(up to 7d), or `off` to resume. Crash retries and automatic health restarts wait until maintenance ends. Probes, memory enforcement and traffic continue. Ordinary snooze pauses alerts alone.
`status --json` reports active `snoozedUntil` times in Unix milliseconds.

## Inspection and changes

- `bulk edit web,api -w default --set persistent=true` previews saved changes and returns a batch `previewId`. Add `--apply` (and `--if-preview <previewId>` to reject stale edits) to write sequentially. Also accepts autostart, restart, health and logBufferLines. No rollback.
- `show web --sources` explains saved defaults. `show web --compare api` lists differing effective fields.
- `show web --check-path /ready` sends a real HTTP probe to the running service without saving. Choose a safe endpoint.
- `clone web staging --port 8081` previews a disabled copy. Add `--apply` to create it. Use `none` for no port. Review copied arguments and paths for credentials and shared storage. Only secret names transfer from the secret store.
- `activity --limit 30` combines the panel audit with recent process events. `notify preview -w default` renders test messages by destination id without sending.
- Use the owner CLI for comparisons, live path checks, cloning and activity.

## Declaring servers

`--template http` probes HTTP GET / and `--template tcp` checks the listening port.
Both need a port. `--template worker` disables probes and takes no port.
Set an HTTP path with `--set health.http.path=/ready`. Use `--patch` for reusable
JSON settings. Explicit health fields override template defaults.

```bash
home-hosted add web --template http --port 4000 -- node server.js            # everything after -- is the command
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

- `edit --dry-run` returns the patch, `changedFields` and the subset read at startup (`nextStartFields`).
  The patch can contain environment values. Prefer `edit web --set port=6832 --dry-run --summary`
  to omit the patch. Both this summary and `bulk edit` previews show saved versus proposed values
  for changed ports, persistence, enabled state, autostart and log buffer size. Other changes
  appear by field name only. `liveBefore` shows what was pending before this edit, or null when
  unavailable. `nextStartFields` compares proposed and saved settings. A field on both lists may
  be reverting an earlier change. Both dry-run formats include a `previewId`.
- Check that the saved values match what was authorized. To save, repeat the same edit with
  `--if-preview <previewId> --json` instead of the preview flags. Use the same CLI version throughout.
  A different target, patch or change to a touched setting invalidates the preview. Unrelated settings
  survive. On mismatch, review a new preview and confirm the revised change. This checks configuration
  at save time, without locking files or checking live process state. Verify with `diagnose` afterward.
- `edit --json` and `PATCH /api/servers/:id` return `changeId` when the save wrote a history entry.
  Match that ID in the same workspace before considering undo. A no-op, an older panel or a
  failed history write can omit it. Never assume the newest entry belongs to this edit.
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
  `ls --all --json` has `workspace: null`. A live configuration error can leave stale rows. Check stderr and
  `unreadableWorkspaces` on exit 1 before assuming a service or port is available. Offline lists omit unreadable workspaces.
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

- `edit --json` and `PATCH /api/servers/:id` return `changeId` when the save wrote a history entry.
  Match that ID in the same workspace before considering undo. A no-op, an older panel or a
  failed history write can omit it. Never assume the newest entry belongs to this edit.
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
home-hosted job runs nightly-backup --run <runId> --json  # one retained run, including an active one
home-hosted job log nightly-backup              # what its runs wrote, newest last
home-hosted job log nightly-backup --run last-failed  # newest retained failure, timeout or spawn error
home-hosted job log nightly-backup --run <id>   # one run's lines; --follow keeps printing new ones
home-hosted job log media/nightly-backup --search error --lines 20   # another workspace; the last 20 matches
```

- `job run` prints the outcome; the output is in the job's log. A second run while one is in flight is refused
  (`JOB_RUNNING`). For long jobs use `--detach --json`, then look up the returned `runId` with `job runs`.
  Check `runs[0].outcome` for success. Exit 0 means the lookup succeeded. An unknown or expired ID
  returns `UNKNOWN_JOB_RUN` and exits 1.
- `NEXT` is `never` for an expression that cannot come due, and `—` for a disabled or broken job.
- Use the `runId` on a `job-failed` problem in `status --attention` with `job log <id> --run <runId> -w <workspaceId>`.
  Empty lines mean no retained output. `enabled: false` in JSON means log persistence is off.
- `job log <id> --run last-failed --json` returns the selected `run`, `outcome`, `exitCode`, `signal` and any recorded spawn `error` even when no lines remain.
  Exit 1 with `NO_RETAINED_FAILURE` means history has no retained failure. Use the exact run ID for a specific incident.
- `job log` reads the last 5000 lines at most, for `--lines` and `--search` too. `--follow --json` prints one
  `{ job, line }` object per line.

## Workspaces

```bash
home-hosted workspace ls                        # id, label, running/declared
home-hosted workspace add media --label "Media"
home-hosted workspace rename media "Media box"
home-hosted workspace rm media                  # stops its servers, deletes its config, secrets and logs (asks; --yes)
home-hosted workspace settings show -w media    # server defaults, log persistence, notifications
home-hosted workspace settings set defaults.autostart=true --set logs.keep=5 -w media
home-hosted workspace settings patch --file ws.json -w media
home-hosted workspace start-all -w media        # start every enabled server in the workspace
home-hosted workspace stop-all -w media         # stop every server (asks; --with-persistent, --yes)
```

- Everything but `ls` needs a running panel.
- Every other command acts in the default workspace; `-w <id>` picks another.
- `show`, `logs`, `usage` and the `job runs` and `job log` commands also take `<workspace>/<id>`, as `status` prints it.
  A command that changes something takes only `-w`, and prints the form to paste.

## Notifications

Notifications belong to a workspace. Every `notify` subcommand except `preview` needs a running panel, and
every subcommand takes `-w <workspace>` and `--json`. See [NOTIFICATIONS.md](./NOTIFICATIONS.md).

```sh
hh notify ls -w default
hh notify add ops --kind telegram --chat-id 123456789 --enabled on
hh notify token ops                       # hidden prompt, or pipe with --stdin
hh notify detect-chats ops                # list chats the bot can see
hh notify add alerts --kind webhook --url https://ntfy.sh/my-topic --format text
hh notify defaults --quiet-hours 23:00-07:00 --set onRecovered=true
hh notify preview                         # offline preview without sending
hh notify test ops                        # live test alert (asks; --yes)
```

| Command | Effect |
| --- | --- |
| `ls` | List destinations, token status, quiet hours and last send results. |
| `add <id> --kind telegram\|webhook` / `edit <id>` | Configure `--chat-id`, `--url`, `--method POST\|PUT`, `--format json\|text`, repeatable `--header "Name: value"` (or `--headers-stdin` to keep auth headers out of argv), `--clear-headers`, `--enabled on\|off`, `--use-own-settings on\|off`, and `--set <policyKey>=<value>`. Header values are redacted in JSON output. |
| `rm <id> [--yes]` | Remove a destination and forget any stored Telegram bot token. |
| `token <id> [--stdin \| --clear [--yes]]` | Store a verified Telegram bot token via hidden prompt or stdin, or forget it. |
| `detect-chats <id>` | List chats a Telegram destination's bot can see. |
| `defaults` | Update workspace notification defaults (`--set <key>=<value>`) and `--quiet-hours HH:MM-HH:MM\|off`. |
| `preview` | Render test messages offline without sending. |
| `test <id> [--chat-id <id>] [--yes]` | Send a live test alert to a saved destination (prompts first). |

## Dynamic DNS

With the panel running, use `hh ddns providers` to list provider IDs and credential fields.
Every command takes `-w <workspace>` and `--json`. [Setup and credential storage](DDNS.md#cli-setup).

```sh
hh ddns account cf --provider cloudflare
hh ddns credentials cf
hh ddns add hello.example.org --account cf
hh ddns on
hh ddns status
```

For both address families, enable IPv6 detection and change the existing entry:

```sh
hh ddns settings --ipv6 on --interval 300 --ttl 1
hh ddns edit hello.example.org --types A,AAAA
```

| Command | Effect |
| --- | --- |
| `providers` | List provider IDs, supported record types and credential fields. JSON includes TTL and proxy capabilities. |
| `account <id> --provider <provider> [--label <name>]` | Declare an account. Use `account <id> --label <name>` to relabel it. To switch providers, create another account and reassign the entries. |
| `credentials <id> [--stdin]` | Replace credentials through hidden prompts or a JSON object from a secret manager. |
| `settings` | Set `--ipv4 on\|off`, `--ipv6 on\|off`, `--ipv4-url`, `--ipv6-url`, `--interval` (seconds, minimum 60) or the workspace `--ttl`. Pass `default` for a URL to restore built-in detectors. |
| `add <host> --account <id>` / `edit <host>` | Set `--types A`, `AAAA` or `A,AAAA` (default A on add), `--account`, `--enabled on\|off`, `--proxied on\|off`, `--ttl <seconds>` or `--zone <domain>`. Reset with `--ttl default` or `--zone auto`. |
| `rm <host>` | Stop managing an entry. Records remain at the DNS provider. |
| `clear-credentials <id>` / `rm-account <id>` | Forget credentials or remove an unused account and its credentials. Check DNS-01 renewals first. |
| `on` / `off` | Start or pause scheduled updates for all workspace records. |
| `status` | Read configuration and last results without contacting the provider. |
| `check` | **Force updates even when scheduling is off.** Exits 1 if an enabled record failed or was skipped. |

Removal, clearing credentials and forced checks prompt first. Use `--yes` for an approved noninteractive operation.
If A and AAAA are separate entries with the same name, select one for `edit` or `rm` with
`--match A` or `--match AAAA`. For a combined entry, omit `--match`. To keep only IPv6,
use `edit <host> --types AAAA`. Check the old A record at your provider separately.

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
home-hosted proxy edit git --dns-account default/cf             # bind a DDNS account for DNS-01 (--dns-account auto clears)
home-hosted proxy edit nas --upstream-skip-verify               # skip TLS check for a self-signed https upstream
home-hosted proxy settings --staging on --dns01 on              # change ACME email, ports, staging, DNS-01 and resolvers
home-hosted proxy cert set corp --cert ./c.pem --key ./k.pem    # upload a manual TLS certificate pair (cert ls, cert rm)
home-hosted proxy retry-cert git                                # ask the CA again for one route's certificate
home-hosted proxy apply                                         # reload engine config (proxy revert rolls back)
home-hosted proxy disable git                                   # stays configured; enable brings it back
home-hosted proxy rm git                                        # asks; --yes
home-hosted proxy status                                        # the engine, its ports, DNS-01 and last error
home-hosted proxy off                                           # every route goes dark, none is lost
```

- **A route is open to everyone** until you add
  [`--sign-in` or `--networks`](./REVERSE_PROXY.md#who-may-open-an-app).
- A public hostname needs the e-mail. `--panel` (the panel itself as the target) needs authentication and your own secret.
- **Saved is not applied.** When the engine does not take a change (not installed, a busy port), the change stays saved,
  the reason is on stderr and in `applyError`, and the exit code is 1. Fix the cause, then run `proxy on` or `proxy apply`.
- `add`, `edit`, `enable`, `disable` and `retry-cert --json` print `{ route }`; `on`, `off`, `settings`, `apply`, `revert`, `install` and `status --json` print the
  engine's side; `cert ls|set|rm --json` prints `{ certificates }`.
- `edit --server <id>` without `-w` keeps the route's workspace; `add` takes the default one.
- `install` is refused while the engine runs: `proxy off`, `proxy install`, `proxy on`. `--tag <version>` picks a release.
- Of two changes made in the same instant, the last one wins.
- Changing a route's target clears `upstreamSkipVerify` unless `--upstream-skip-verify` is passed on the same `edit`.

## Undoing a config change

```bash
home-hosted history ls                 # servers, jobs and settings of the default workspace, newest first; -w <workspace>
home-hosted history ls --server web -w media --limit 5  # recovery summary without config values
home-hosted history ls --panel         # the panel-wide settings and the reverse proxy
home-hosted history undo mb1x2c9f3a21  # asks first; --yes. Add -w or --panel as for ls
```

The server filter requires an explicit workspace. It selects matching changes before applying the
limit and returns JSON. Check all `paths` in the change, including other servers. A nonempty
`changedSince` blocks undo. `removesOnUndo` names entries that would be removed. Review
`wholeList` changes in the panel. Older panels can omit differences hidden by masking during
a reorder. An empty conflict list does not guarantee the panel can apply the undo.

The unfiltered list shows who made each change and the values before and after. **Undo takes back only that change** and keeps later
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

## Diagnose a service

`home-hosted diagnose media/web --json` separates the target's own `attention` from the state of its
dependencies. Read `dependencies` in startup order. A disabled dependency blocks startup. A stopped
dependency can start automatically. The supervisor can proceed past an unhealthy running dependency
and skips missing IDs. A dependency problem alone does not establish why the target failed.

The dependency list is absent offline, on older panels and when no dependencies are configured.
MCP `get_server` includes up to 20 dependency rows and reports any `dependenciesOmitted`.

Add `--resources` to compare 24-hour CPU and RSS peaks with the bucket containing the current
health failure onset or the last recorded crash, exit or unhealthy transition. CPU is a percentage
of one core and RSS is in bytes. A bucket can include readings after the event. An exit may be
intentional. Timing alone does not establish cause. Missing history returns `resources: null`.
A missing bucket means there was no matching reading in the window.

In the owner CLI, `home-hosted activity --server media/web --limit 10` interleaves recent process
events with requests targeting that server, newest first. It filters the newest 1,000 panel audit
records before applying the output limit. Records without a workspace or server ID are excluded.
An audit timestamp marks the request, and field names describe submitted keys. Check the outcome
and current settings before inferring a change.

## What `status` tells you

For compact JSON, combine these filters. They also apply to `--upgrade`.

- `status --server web` matches the exact ID across workspaces. Check the reported `home` and each `workspaceId` before acting. Problems include matching orphans and workspace server configuration errors, even when no entry matches. Jobs are excluded.
- `status -w media` limits services and problems to that workspace.
- `status --attention` keeps flagged services and reported problems.

An empty result with `inventoryAvailable: true` means no visible matches. Resolve configuration errors before assuming a service is absent. When false, the panel could
not supply the full inventory. A stopped panel exits 1.

`home-hosted status --upgrade` prints a read-only JSON report. Compare the local CLI
and running panel before changing versions. A newer CLI may already be installed.
Check `update` for cached release notes, `problems` for existing failures and
`entries` for restart impact. Each live entry's `stoppingDependencies` lists known direct and
transitive dependencies that stop with the panel, even outside a server filter.
A service marked `leave-running` may lose access to them. Missing data on an older
panel does not rule out disruption. No registry request is made. A missing cache says
nothing about available releases. Exit 1 means the full inventory was unavailable.
Use the original installer and launcher. After restarting, run
`home-hosted status --upgrade --verify-version X.Y.Z` with the intended version.
Require exit 0 and `verification.result: "verified"` for a matching running version,
healthy panel and readable workspace inventory. Check individual services separately.
Older CLIs may ignore the flag, so missing evidence means unverified.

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
  `health: "unhealthy"`. Pending edits add `restartRequired: true` and, when available, `restartFields`.
  A pending edit alone does not flag a failure.
  For live processes, `panelStopAction` is `stop` or `leave-running` on ordinary shutdown. Treat an absent field as unknown. The `--with-persistent` flag stops both groups.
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
home-hosted logs --files -w default                             # list on-disk rotated log files
home-hosted logs web --file web.log.1 --out ./web.1.log         # read or export one rotated log file
home-hosted logs web --clear                                    # clear in-memory buffer (--persisted --yes deletes files too)
home-hosted usage                # CPU and memory per server, loudest first
home-hosted usage web --since 24h   # one server's history: a leak, or what led to a crash
home-hosted host                 # live host CPU, memory, swap, disks, temperature and alerts (--json)
home-hosted host --metrics       # raw Prometheus metrics from /api/metrics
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

- **`backup`** `ls`/`list`, `create`, `restore`, `test`, `copy`, `rm`, `password`, with the panel up or down:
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

- **DSH** gets a compact tool guide when `--dir` points to `$DSH_HOME/skills` with `DSH_HOME` set.
  Refreshes preserve that profile. Named targets and exports use the full CLI guide.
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

- **Find services:** call `list_servers` with `{"allWorkspaces":true,"id":"web"}` to find every permitted match. Check `fileErrors` (`fileError` for one workspace) for stale or missing entries.
  Omit `id` for the whole inventory. Filter with `attention: true` for failures or `restartRequired: true` for
  pending changes. Use the returned `workspaceId` as `workspace` on follow-up calls. Without `allWorkspaces`,
  the tool reads one workspace (the default if omitted).
- **Find jobs:** call `list_jobs` with `{"allWorkspaces":true,"attention":true}` for broken jobs and last runs
  that failed, timed out or could not start. Omit `attention` for every job, or add `id` for exact matches.
  Check `fileErrors` for missing inventories. A single-workspace read includes the command and uses
  `fileError`. With `logs` alone, supply the workspace and id yourself.
- **Changing:** `update_server` and `update_job` merge `env` key by key; `null` removes a variable. Restart only when the
  answer says `restartRequired: true`. `warnings` says when an `env` names a secret.
- **Starting:** without `waitSeconds`, `start_server` and `restart_server` only acknowledge; check `get_server`. With it
  (1 to 50) they answer `ready`, `running` (nothing checks its health), `starting`, or what went wrong.
- **Deploying:** a deploy can succeed while its restart is refused: read `restart.outcome`.
- **Recovery:** match `update_server`’s optional `changeId` in `config_history` in the same workspace.
  If verification fails after saving, check history before retrying. Check `changedSince` before `undo_config_change`. A no-op or older panel can omit the ID.
- **Jobs:** pass `run_job`'s `runId` to `job_log` for that run's outcome and retained output (needs `read` and `logs`).
  Use `{"id":"sync","runId":"last-failed"}` for the latest retained failure after a retry. `NO_RETAINED_FAILURE` means none remain in history.
  Without `logs`, match `last.runId` in `list_jobs` before reporting `last.outcome`.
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

### Try MCP on a throwaway panel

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
free-port. See [account limits](./SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something).

When done, remove the client entry and run `npx home-hosted --home ./demo down` **before** deleting
the demo directory.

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
