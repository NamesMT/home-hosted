# Jobs

A **job** is a reusable command that runs on demand or on a schedule. **Its exit code is the outcome**: `0` succeeded, anything else failed. Unlike a
[server](./SERVERS.md) there is nothing to keep up: no port, health probe or restart.

Leave the schedule blank and choose **Run now** whenever you need the command. Manual jobs skip boot catch-up.

Create one from the **Jobs** page (cron presets, a live preview of the next three runs), with
`home-hosted job add <id> [--schedule "<cron>"] -- <command>` ([CLI.md](./CLI.md#jobs)), or write it
into the workspace's `jobs.config.json`:

```json
{
  "jobs": [
    {
      "id": "nightly-backup",
      "schedule": "0 3 * * *",
      "command": "./scripts/backup.sh",
      "args": ["--full"]
    }
  ]
}
```

The Jobs page updates live: what is running now, when each job runs next, and how its last run ended
(**ok**, **failed**, **timed out**, **stopped**, **did not start**). **Run now** starts a run at once;
**Stop** ends one. **Runs** lists a job's last 50 runs and shows what the one you pick wrote.

A failed, timed-out or unstartable run **notifies like a crash** ([NOTIFICATIONS.md](./NOTIFICATIONS.md)).

## The fields

| field | default | what it is |
| --- | --- | --- |
| `id` | required | names the job, its log and its run history. Lowercase, digits, `-` and `_` |
| `label` | the id | what a page shows beside the id |
| `description` | — | free text for your own notes |
| `enabled` | `true` | off means it does not run on its schedule; a run in flight still finishes |
| `command` | required | resolved against the **panel's** `PATH`, like a server's |
| `args` | `[]` | one array entry per argument — no shell parsing |
| `cwd` | `.` | relative to the project the panel was started from |
| `env` | `{}` | extra environment for the run |
| `secretEnv` | `[]` | the **names** of secrets to export; the values live in the workspace secrets file |
| `schedule` | manual only | Optional 5-field cron in host local time. Clear it to stop automatic runs. |
| `timeoutSeconds` | `3600` | how long one run may take before the panel ends it: 1 second to a day |
| `catchUp` | `true` | when the panel starts after missing an occurrence, run it once (see below) |

`{id}`, `{label}`, `{cwd}`, `{projectDir}`, `{dataRoot}` and `{home}` expand in `args` and `env`, as on
a server.

A job the panel cannot read — a cron typo, an unknown field — is shown on the Jobs page with what is
wrong and does not run; the other jobs in the file still do. A file that is not valid JSON stops every
job in it until it is fixed, and the page says so.

<details>
<summary>The expression</summary>

`minute hour day-of-month month day-of-week`, in the **host's local time**. Each field takes `*`, a
number, a range `1-5`, a list `1,15`, a step `*/15` or `0-30/10`; month and weekday also take names
(`jan`, `mon`). `0` and `7` are both Sunday. When both day fields are restricted, a day matching
**either** runs (classic cron). No seconds field and no `@daily`-style macros.

| expression | runs |
| --- | --- |
| `*/15 * * * *` | every 15 minutes |
| `0 * * * *` | every hour |
| `0 3 * * *` | every day at 03:00 |
| `0 3 * * 1` | every Monday at 03:00 |
| `0 3 1 * *` | on the 1st of every month at 03:00 |

A wall-clock time that happens twice when the clocks go back runs once. One the clocks skip when
they go forward does not run that day: `30 2 * * *` in a zone that jumps 02:00 to 03:00 misses the
spring change, so pick a time outside the gap for work that must happen daily.

</details>

### When a run happens

- **One run per occurrence.** A run still going when the next occurrence comes due makes that
  occurrence **skip** (the job's log says so); runs never queue.
- **A new or changed schedule waits for its next occurrence.** Creating a job, enabling it again, or
  editing its schedule never runs a time that already passed.
- **Catch-up at start only.** When the panel starts and a job's most recent occurrence passed while it
  was down, a job with `catchUp` on runs that one occurrence once — not one per missed day. A job that
  has never run is not caught up. Turn `catchUp` off for work that must only happen on time.

### A job's secret environment

`secretEnv` names variables whose **values** are kept in the workspace secrets file (0600) instead of
in `jobs.config.json`, where every backup and every `git diff` would show them. Declare the name, save,
then set the value on the Jobs page or with the CLI:

```bash
home-hosted secret set nightly-backup BACKUP_TOKEN   # prompts without echo; --stdin reads a piped line
home-hosted secret ls nightly-backup                 # the names, and which have a value
```

A value for an undeclared name is refused, and a run receives values only for names the job declares.

## From the command line

```bash
home-hosted job ls                              # schedule, next run, last outcome
home-hosted job run nightly-backup              # waits; exits 0 only when the run succeeded
home-hosted job run nightly-backup --detach     # starts it and returns
home-hosted job stop nightly-backup
home-hosted job disable nightly-backup          # and `enable`
home-hosted job runs nightly-backup             # the last runs, newest first
home-hosted job log nightly-backup --run <runId> --follow
```

Every `job` command talks to the running panel. More in [CLI.md](./CLI.md#jobs).

<details>
<summary>Where a run's output and history go</summary>

- **Output** goes to the job's own log, `<workspace>/.logs/jobs/<id>.log`, which rotates by the
  workspace's log size settings and is kept even when `logs.persist` is off. Each run writes a line
  when it starts and one when it ends, naming its run id.
- **Run history** is `<workspace>/.state/jobs/<id>.runs.jsonl`, the last 50 runs. It survives a
  restart: it is how the panel knows a job already ran. A run the panel was watching when it stopped
  is recorded as **interrupted**.
- **Removing a job** stops a run in flight, then deletes its run history, its log and its stored
  secret values, so a job declared again under the same id starts clean.
- Over the API: `GET /api/jobs/:id/runs` and `GET /api/jobs/:id/runs/:runId` ([API.md](./API.md)).

</details>

## Coming from earlier versions

`home-hosted migrate` moves jobs that a `servers.config.json` still declares into `jobs.config.json`,
and renames `timeoutMs` to `timeoutSeconds` (rounded up). The panel reads an old `timeoutMs` either
way, and writes the new name the next time it saves the job.