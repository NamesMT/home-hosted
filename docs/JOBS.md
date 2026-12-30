# Jobs

A **job** is a command that runs on demand or on a schedule. **Its exit code is the outcome**: `0` succeeded, anything
else failed. For a process to keep running, use a [server](./SERVERS.md).

Create one from the **Jobs** page, with `home-hosted job add <id> [--schedule "<cron>"] -- <command>`
([every `job` command](./CLI.md#jobs)), with `POST /api/jobs`, or in the workspace's `jobs.config.json`:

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

The Jobs page shows what is running, when each job runs next and how its last run ended: **ok**, **failed**, **timed
out**, **stopped** or **did not start**. **Runs** lists the last 50 and what each wrote. A failed, timed-out or unstartable
run [notifies like a crash](./NOTIFICATIONS.md).

## The fields

| field | default | what it is |
| --- | --- | --- |
| `id` | required | names the job, its log and its run history. Lowercase, digits, `-` and `_` |
| `label` | the id | the name shown |
| `description` | — | free text |
| `enabled` | `true` | `false` stops the schedule; a run in flight still finishes |
| `command` | required | one program, looked up on the **panel's** `PATH` |
| `args` | `[]` | one array entry per argument; no shell |
| `cwd` | `.` | relative to the project directory |
| `env` | `{}` | extra environment |
| `secretEnv` | `[]` | the **names** of [secrets](#a-jobs-secret-environment) to pass |
| `schedule` | manual only | a 5-field cron [expression](#the-expression), in the host's local time. Clear it to stop automatic runs |
| `timeoutSeconds` | `3600` | the panel ends a longer run: 1 second to a day |
| `catchUp` | `true` | run once at panel start when an occurrence was missed |

`{id}`, `{label}`, `{cwd}`, `{projectDir}`, `{dataRoot}` and `{home}` expand in `args` and `env`.

A job with an error (a cron typo, an unknown field) is shown with the reason and does not run; the others do. A file that
is not valid JSON stops every job in it.

**Changing a job:** `PATCH /api/jobs/:id` takes only the fields to change. `env`, `args` and `secretEnv` are replaced whole; `null`
clears `label`, `description` or `schedule`.

### The expression

`minute hour day-of-month month day-of-week`. Each field takes `*`, a number, a range `1-5`, a list `1,15` or a step
`*/15` or `0-30/10`; month and weekday also take names (`jan`, `mon`). `0` and `7` are Sunday. When both day fields are
restricted, a day matching **either** runs. No seconds field, no `@daily`.

| expression | runs |
| --- | --- |
| `*/15 * * * *` | every 15 minutes |
| `0 * * * *` | every hour |
| `0 3 * * *` | every day at 03:00 |
| `0 3 * * 1` | every Monday at 03:00 |
| `0 3 1 * *` | on the 1st of every month at 03:00 |

A time that happens twice when the clocks go back runs once. One they skip when they go forward does not run that day, so
pick a time outside 02:00–03:00 for daily work.

### When a run happens

- **Runs never overlap or queue.** An occurrence that comes due during a run is skipped, and the log says so.
- **A new, changed or re-enabled schedule waits for its next occurrence.**
- **Catch-up happens only when the panel starts**, once, for the most recent missed occurrence. A job that has never run is
  not caught up. Set `catchUp` to `false` for work that must run only on time.

### A job's secret environment

`secretEnv` names the variables; their values are in the workspace secrets file (0600). Declare the name, save, then set
the value on the Jobs page or with the CLI:

```bash
home-hosted secret set nightly-backup BACKUP_TOKEN   # prompts without echo; --stdin reads a piped line
home-hosted secret ls nightly-backup                 # the names, and which have a value
```

A value for an undeclared name is refused.

## Where a run's output and history go

- **Output:** `<workspace>/.logs/jobs/<id>.log`, rotated by the workspace's log settings and written even when
  `logs.persist` is off. Each run marks its start and end with its run id. Run details search the latest 5,000 lines
  of the job log. A long retry can push the failed run out of this window. Empty lines mean no output could
  be attributed to that run. Check the recorded outcome and any spawn error separately.
- **History:** `<workspace>/.state/jobs/<id>.runs.jsonl`, the last 50 runs. A run cut off by the panel stopping is
  **interrupted**. Over the API: `GET /api/jobs/:id/runs` and `GET /api/jobs/:id/runs/:runId`.
- **Removing a job** stops a run in flight and deletes its history, log and secret values.

## Coming from earlier versions

`home-hosted migrate` moves jobs that a `servers.config.json` still declares into `jobs.config.json`, and renames
`timeoutMs` to `timeoutSeconds` (rounded up). The panel still reads `timeoutMs`.
