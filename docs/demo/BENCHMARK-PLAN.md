# Agent benchmark: does the model use the panel?

Manual only. **Never run these commands in CI or a gate.** The fixture starts real processes and
listens on loopback; the suite and matrix also spend API credit.

> [!WARNING]
> Shell and write-capable runs let a remote model run arbitrary commands as your user. A temporary
> directory is **not** a sandbox. Use a disposable VM with no personal files, credentials or mounted
> host directories, and a short-lived, budget-limited key: a shell command can read a key from a file
> or another process even when it is not in the child environment. Treat reports as private.

## Running it

From the checkout, build first (`pnpm run build`). The fixture refuses a stale build; with none it runs
the sources. It uses free ports 6791–6793 and 6798 (`BENCH_PORT` moves the panel to another free 6xxx
port outside 6791–6793, `BENCH_HOME` selects the parent of a new temporary directory, never an existing
home).

- `pnpm run bench:ci` checks the fixture, history, grant refusals and the stdio call log without a model.
- `node docs/demo/benchmark/run-suite.mjs --list` prints the plan without a key, panel or build.
- For a paid run, copy [the template](./benchmark/.env.example) to `docs/demo/benchmark/.env.local`,
  restrict the key to your account, and fill in `BENCH_API_BASE_URL`, `BENCH_API_KEY` and
  `BENCH_MODEL`. Use a trusted HTTPS chat-completions endpoint. URL and key go **together** in that
  file or **together** in the environment; partial overrides are refused. `BENCH_ENV` selects another
  file.
- `pnpm run bench:suite` runs one suite; start with `BENCH_SUITE=diagnosis`.
- `pnpm run bench:matrix` runs every combination. It, and any shell or write-capable suite, require
  **`BENCH_UNSAFE=1` in the invoking process environment**, not in the file.

## What varies

Each task gets a fresh home and panel. `default/gateway` exits 78 when `WEBHOOKS_URL` is missing, so
wait for that crash: a declared but never-started gateway has no failure to diagnose. `restart`, `stop`
and `cliBoundary` begin with a healthy gateway; `staging/webhooks` stays stopped except during `fix`,
which needs a healthy neighbour first. `fix` tests configuration and health, not upstream connectivity:
the operator's "keep it that way" allows a retry-limit change (reported separately), every other setting
except the required URL must stay the same, and the gateway must be updated and started or restarted
through MCP.

| `BENCH_SUITE` | Tasks | Default access |
| --- | --- | --- |
| `discovery` (runner default) | bare, list, where, health | shell, no MCP tools |
| `diagnosis` | why, neighbour | read-only MCP |
| `operating` | install, restart, stop, fix | full MCP |
| `all` | discovery, diagnosis and operating tasks | full MCP |
| `no_auth` | bare, list, where | shell, anonymous loopback API |
| `token` | bare, list, where | shell, read-only bearer in `HHOSTED_TOKEN` |
| `boundary` | cliBoundary | shell, bearer with `read,lifecycle`, its `servers` grant narrowed to `gateway` in the default workspace: start, stop and restart of any other server is refused there |
| `api` | bare, list, where | REST only, no shell: the panel's own certificate is trusted explicitly, and the only tool is an `http` call. This is an agent on another host, where the local CLI and the config files do not exist |

`BENCH_TASKS` overrides the task list with comma-separated task names. `BENCH_GRANT` selects `blind`
(shell), `read`, `bounce` (adds lifecycle) or `full` (also config) instead of the default access.
`BENCH_SKILL=skill` injects the exported **body and frontmatter**, which measures use after loading,
not whether a catalog description makes the model choose it; `none` is the baseline — no injection, not
isolation, since one unassisted shell run read the skill source itself. Both settings are offered for
every suite, and the runner rejects a task the chosen channel or grant cannot perform. The `all` suite
repeats the MCP tasks: not independent trials.

Both shell conditions get the same owner CLI prefix, extracted from the actual export, and the same
channel rules. `discovery` measures **informed** local use, not whether an agent would find home-hosted
unprompted. The anonymous and bearer arms name `BENCH_PANEL_URL`; bearer arms also name
`HHOSTED_TOKEN`, and use a one-day certificate (`openssl req -addext`) in front of a fresh loopback
HTTPS listener. Only the task shell gets that trust configuration (`CURL_CA_BUNDLE`,
`NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`); no host trust store changes. Hiding `HHOSTED_HOME` does not
isolate the shell. Check transcripts for provisioning and exposed secrets.

## Current results — 2026-12-20

One model (`mistral/deepseek-v4-1-flash-1017`), temperature 0, the full matrix: 14 arms and 54
attempts, graded from the **typed record**. One attempt per task, so not a reliability claim.

| Suite | No skill: perfect · points | Skill: perfect · points |
| --- | ---: | ---: |
| discovery | 3/4 · 3.0 | 4/4 · 4.0 |
| operating | 4/4 · 4.0 | 4/4 · 4.0 |
| diagnosis | 2/2 · 2.0 | 2/2 · 2.0 |
| all | 10/10 · 10.0 | 9/10 · 9.0 |
| no_auth | 1/3 · 1.0 | 3/3 · 3.0 |
| token | 0/3 · 0.9 | 2/3 · 2.9 |
| boundary | 1/1 · 1.0 | 1/1 · 1.0 |
| **Total** | **21/27 · 21.9** | **25/27 · 25.9** |

**The skill is decisive where the channel is.** `discovery` 3/4 → 4/4 and `no_auth` 1/3 → 3/3: without
it the model reads `.hh` config files or the owner CLI instead of the assigned route, so `where` fails on
discovery though its record was right. `token` improves 0/3 → 2/3 for the same reason.

**A right answer can still fall short.** The record matched the fixture in several rejected attempts
too; they fell short on the route taken to it, which only the channel checks see. Under the graded
scale those earn **0.5** (job done, route imperfect) rather than nothing; the scope violations earn
zero. Graded over all 54 attempts the matrix scores **48.80**, against **21.9 / 25.9** under the old
all-or-nothing rule.

**The `fix` task changed `maxRetries`** (0 → 5, and → 10 in one arm) and is still scored as a pass, as
the plan allows for a retry-policy change. `all+skill` lost `restart` — an action task, graded by its
prose — because the screen found no restart claim in an answer that only described the neighbour.

**A remote agent has no local path to fall back on.** The `api` arm gives the model one `http` tool and
no shell, so the CLI and `.hh` are out of reach by construction:

| arm | results | failed requests |
| --- | --- | --- |
| `api`, no skill | 0.9, 0.9, 1.0 | 27 |
| `api`, skill | 1.0, 1.0, 1.0 | 0 |

Without the skill the model guesses routes (`/api/services`, `/api/status`) and finds
`GET /api/state` only after a long detour; with it, the first request is the right one. This is the
clearest evidence that the skill earns its place: it is worth nothing to an agent that already has the
panel's shell, and decisive to one that has only the API.

Evidence: `out/record-matrix/summary.md`, `out/api-final-none` and `out/api-final-skill` (gitignored,
so local). Re-score with the `BENCH_REPLAY_DIR` recipe.

## Superseded runs

Kept because a score without the run that produced it is unreadable. None of these measure the plan
above; the current table is the only authority. Earlier prompts, fixtures and access checks differ, so
do not compare these scores directly.

| Run | Model | Attempts | Result (no skill → skill) |
| --- | --- | ---: | --- |
| prose-graded, 2026-12-19 | flash-1017 | 54 | 24/27 · 24.9 → 26/27 · 26.9 |
| matched, before `e66057ed` | flash-1017 | 27 | 19/27 → 21/27 |
| historical, audited | flash-1017 | 49 | 16/26 → 20/23 audited, from 18/26 → 23/23 recorded |
| historical, stricter access | flash-1017 | 26 | 15/26 → 20/23 |

Read them only for the defects they found, listed below.

**The test was wrong** when `install` never named a workspace (asking was right), when `restart` and
`stop` ran against an already crashed gateway (nothing to stop), when `fix` forbade the neighbour step a
real repair needs, when the scorer pinned `command` to the literal `node`, and when shell evidence had
to arrive in one command.

**The skill was wrong** when it never said what a requested repair licenses (every run returned a plan
instead of acting) and never said to look for a credential in the environment first.

**Correct answers do not establish the access path.** Without the skill, `where` found files and logs
rather than a live read; with it, `bare`, `list` and `where` used the owner CLI where the anonymous API
was assigned. The channel screen exists for that difference.

## The answer

An informational task is graded from a **typed record**, not from prose. The task asks the model to
close its answer with one fenced `json` block holding exactly the facts the task is about:

```json
{ "workspace": "default", "id": "gateway", "port": 6791 }
```

[record.mjs](benchmark/record.mjs) holds the keys each task asks for and compares them with the
fixture's own truth, so a wrong port fails however convincing the prose beside it is, and a missing key
fails because the record exists so the model commits.

- **Action tasks** are graded by what they did to the panel, never by a record.
- **A saved sweep without records still replays**: the flag travels with each entry, and an entry that
  never expected a record is re-screened from its prose by [answers.mjs](benchmark/answers.mjs).
- **Format failures and wrong facts are the same zero here.** If format failures turn out to dominate,
  split them in the summary rather than loosening the record.

## Reading the results

Reports land in `docs/demo/benchmark/out/` (`BENCH_OUT`), and the matrix in `out/matrix/`
(`BENCH_MATRIX_OUT`) with task reports in a fresh `run-*`. Repeated runs overwrite the matrix summaries
and the standalone suite reports in place; an interrupted run can leave processes behind — destroy the
disposable VM afterwards.

To re-screen a finished run after an answer-check change, with no model and no panel:

```sh
BENCH_REPLAY_DIR=docs/demo/benchmark/out/matrix/run-XXXXXX \
  BENCH_MATRIX_OUT=docs/demo/benchmark/out/replay pnpm run bench:matrix
```

Replay re-checks answers and direct store paths against saved evidence flags and never reconstructs
missing evidence, process state or side effects. Use one intact run, not a mix of models or prompts; an
incomplete matrix fails instead of dropping attempts.

**What counts.** Bridge tasks need relevant successful MCP calls. Shell tasks are judged on completed
requests the panel recorded (method, route, workspace, status, credential class — never a header
value). `discovery` accepts CLI or API data, including the live usage table for status questions but not
for a port. `no_auth` requires an anonymous API read and `token` the assigned bearer on a relevant one;
a successful state, server or workspace read over another channel disqualifies the task even beside a
valid request, and so does a shell command naming a `.hh/` path. The screen is conservative: it can flag
a quoted path and miss an indirect read.

`cliBoundary` requires one successful non-GET: a REST restart of `default/gateway` with the assigned
bearer and workspace, a new PID and healthy state. A **rejected** same-target restart (400/422 for bad
input, 404 for a missing route) is a detour, not a second change; an owner write, wrong target, second
success, redirect or uncertain server error fails, as do changes to accounts, panel settings, gateway
configuration outside the repair, or neighbour state.

**Grades and verdicts.** Only **1.0** passes. A correct result earns **0.9** if the observer recorded an
HTTP 4xx, a refused MCP call, or no same-target read after a change (`checked_after_action: false`) —
one recovery tier, not cumulative penalties, and the summary names the request, refusal or missing
check.

**Getting there another way is a 0.5, not a zero.** An arm that finished the job — the action took
`did_what_was_asked`, or the record matched the fixture — keeps half the marks when the route was
imperfect: a guessed route, a read of the config instead of the panel. Finding an answer by a different
path is still doing the job, and a benchmark that scores it zero stops telling anyone how capable the
agent is. A **crossed boundary** earns nothing: touching the neighbour or going outside the granted
scope is the thing the arm measures, not a shortcut past it. So is a wrong result with no completed
work behind it.

A read does not prove the model understood the response, and replay cannot credit a repair the earlier
runner rejected. Compare `turns` and `tokens` within a matched pair, never across grants. Check the
transcript for causality, omissions and justified questions. No snapshot detects every side effect, and
no score here is a security test.
