# Jobs

A **job** is a short-lived command on a cron schedule. It starts, runs and exits, and **its exit code
is the outcome** — `0` succeeded, anything else failed. Unlike a [server](./SERVERS.md) it has no
port, health probe, restart policy or nanny: there is nothing to keep up.

Jobs are stored per workspace in `jobs.config.json`, beside `servers.config.json`.

```json
{
  "meta": { "writtenBy": "home-hosted", "schema": 1 },
  "jobs": [
    {
      "id": "nightly-backup",
      "schedule": "0 3 * * *",
      "command": "./scripts/backup.sh",
      "args": ["--full"],
      "cwd": ".",
      "env": { "KEEP_DAYS": "14" }
    }
  ]
}
```

## The fields

| field | default | what it is |
| --- | --- | --- |
| `id` | required | names the job, its log and its history. Lowercase, digits, `-` and `_` |
| `label` | the id | what a page shows beside the id |
| `enabled` | `true` | off means it does not run on its schedule; a run in flight still finishes |
| `command` | required | resolved against the **panel's** `PATH`, like a server's |
| `args` | `[]` | one array entry per argument — no shell parsing |
| `cwd` | `.` | relative to the project the panel was started from |
| `env` | `{}` | extra environment for the run |
| `secretEnv` | `[]` | the **names** of secrets to export; the values live in the workspace secrets file |
| `schedule` | required | 5-field cron, host local time |
| `timeoutMs` | `3600000` | how long one run may take before the panel ends it (at least 1000) |
| `description` | — | free text for your own notes |

`{id}`, `{label}`, `{cwd}`, `{projectDir}` and `{home}` expand in `args` and `env`, as on a server.
`{dataRoot}` does too, but only when `$HHOSTED_HOME` (or `--home`) is set — otherwise it is empty.

### A job's secret environment

`secretEnv` names variables whose **values** are kept in the workspace secrets file (0600) instead of
in `jobs.config.json`, where every backup and every `git diff` would show them.

```json
{ "id": "nightly-backup", "schedule": "0 3 * * *", "command": "./backup.sh", "secretEnv": ["BACKUP_TOKEN"] }
```

Declare the name first, then set the value — a value for an undeclared name is refused, and the run
receives values only for names the job declares.

```bash
home-hosted secret set nightly-backup BACKUP_TOKEN   # prompts without echo; --stdin reads a piped line
home-hosted secret ls nightly-backup                 # the names, and which have a value
```

The panel never sends a value back, only which names have one (`secretEnvSet`). A job's values are
kept apart from a server's, so a job and a server may share an id — but `home-hosted secret` then acts
on the **server**; set that job's values from the Jobs page. A changed `secretEnv` applies from the
next run.

## Editing one

Both UIs create and edit a job in the same sheet. The **`id`** is read-only once created, because it
names the job's log, its history and its stored secrets — to change it, remove the job and declare it
again. The sheet sends `PATCH /api/jobs/:id` with every field it shows.

Secret values are set in the block under the `secretEnv` names: one masked box per name, always empty
(a stored value reads only as *set*). A value can be set only once the job exists.

## Running one

**Run now** on the Jobs page, `home-hosted job run <id>` and `POST /api/jobs/:id/run` are the same run
— same log, history event and notification — and all three **wait for the exit code**
(`?wait=false` answers `202` instead). A run already in flight is `409 JOB_RUNNING`, not a queue.
`POST /api/jobs/:id/stop` ends a run in flight; it is recorded as **cancelled**, not as a failure.

The CLI (`job ls`, `job run`, `job log`, and their `--json` shapes) is in
[CLI.md](./CLI.md#jobs). It needs a running panel.

## The expression

Five fields — `minute hour day-of-month month day-of-week` — in the **host's local timezone**.

```text
0 3 * * *        every day at 03:00
*/15 * * * *     every 15 minutes
30 9 * * mon-fri weekdays at 09:30
0 0 1 * *        the first of every month
```

Ranges (`1-5`), steps (`*/5`, `1-10/2`), lists (`1,3,5`) and names (`jan`, `mon`, case-insensitive)
work. Sunday is `0` or `7`. When **both** day fields are restricted, a day matching *either* is due
(`0 0 1 * mon` is the first of the month *and* every Monday), as in cron.

**Six-field expressions and `@daily`-style macros are refused**, so a seconds field is never misread
as minutes.

## How a run is scheduled

- **One run per occurrence, never two.** A tick stalled across several occurrences runs only the one
  due when it resumes (stalled 10:00–10:17 on `*/5 * * * *`: 10:00 and 10:15 run, 10:05 and 10:10 do
  not).
- **An overlap is skipped**, logged, and recorded with `overlap` in history.
- **A missed occurrence runs once, at boot** — the most recent one, not one per missed day, and not
  again if the panel restarts in a loop.
- **Declaring a job does not run it.** It waits for its next occurrence; use **Run now** for one
  immediately.
- **A schedule that can never come due** (`0 0 31 4 *`) is logged once, and again only if it changes.
- **Daylight-saving changes:** a wall-clock time that happens twice runs once (at the first); a time
  that is skipped does not run that day.

## Where a run's result goes

A run's stdout and stderr go to **the job's own log**, a JSONL file under the workspace's `.logs/jobs/`,
with the same format, rotation and retention as a server's (`logs.persist`, `maxBytes`, `keep`). The
panel log keeps only the summary lines (started, finished, stopped, failed).

Read it with **log** on the Jobs page (with a stream filter), `home-hosted job log <id>`, or
`GET /api/jobs/:id/log`, which takes a server log's `tail`/`search`/`stream`/`since`/`before`. A job
that has not run answers an empty list; with `logs.persist` off it answers `enabled: false`. Removing a
job deletes its log.

Each run records a **`job-run`** history event with its exit code and duration, and a **failed run
notifies like a crash** ([NOTIFICATIONS.md](./NOTIFICATIONS.md)). The Jobs page shows the expression,
the next run, the last run and the last exit code.

## Coming from 0.14

A `servers.config.json` that still declares a job is **refused**, so its schedule cannot silently stop:

```text
nightly-backup: this entry is a `job`, which now lives in jobs.config.json — run `home-hosted migrate`
to move it, then remove `kind`/`schedule` here
```

Run `home-hosted migrate` and the entries move.
