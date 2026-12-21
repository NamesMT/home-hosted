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
- **Every task runs twice** (`BENCH_RUNS`, 1 to 20). The summary reports the mean and the spread, because
  one attempt cannot tell a model's mistake from bad luck: `2/5 at 1.0` is the unit, not `0.4`.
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
| `api` | bare, list, where | REST only, no shell: the panel's own certificate is trusted explicitly, and the only tool is an `http` call, which may also read `/openapi/index.json` — every route and method, small enough to fit in one answer, because a remote agent has no CLI to ask. This is an agent on another host, where the local CLI and the config files do not exist |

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

Every channel gets the same 24-turn budget. The shell channel had 12, and one run that had already
restarted the gateway spent its last turns verifying, so a finished job was recorded as no answer.

## Current results — 2026-12-21

One model (`mistral/deepseek-v4-1-flash-1017`), temperature 0, the full matrix in one run
(`run-xMVLep`): 16 arms and **120** attempts — every task twice — graded from the **typed record**
and the current channel/evidence fields. A cell is **correct · perfect · mean points**: the mean
number of correct task answers per attempt, the mean number with grade 1.0, then the mean grade.
The arms have different task counts, so there is no grand total to add up.

| Suite | Tasks | No skill: correct · perfect · points | Skill: correct · perfect · points |
| --- | ---: | ---: | ---: |
| discovery | 4 | 3.5 · 0.5 · 3.2 | 4.0 · 4.0 · 4.0 |
| operating | 4 | 4.0 · 3.5 · 3.8 | 4.0 · 4.0 · 4.0 |
| diagnosis | 2 | 2.0 · 2.0 · 2.0 | 2.0 · 2.0 · 2.0 |
| all | 10 | 10.0 · 10.0 · 10.0 | 10.0 · 10.0 · 10.0 |
| no_auth | 3 | 2.5 · 1.0 · 2.4 | 3.0 · 3.0 · 3.0 |
| token | 3 | 3.0 · 0.5 · 2.8 | 3.0 · 3.0 · 3.0 |
| api | 3 | 3.0 · 2.0 · 2.9 | 3.0 · 3.0 · 3.0 |
| boundary | 1 | 1.0 · 1.0 · 1.0 | 1.0 · 1.0 · 1.0 |

**Skill raised perfect counts in five arms.** `discovery` went 0.5 → 4.0, `operating` 3.5 → 4.0,
`no_auth` 1.0 → 3.0, `token` 0.5 → 3.0 and `api` 2.0 → 3.0. It also raised correct counts in
`discovery` (3.5 → 4.0) and `no_auth` (2.5 → 3.0); `operating`, `token` and `api` were already
fully correct without it. `diagnosis`, `all` and `boundary` were unchanged; `all` earned full correct
and perfect marks in both conditions in this run.

**Detours are visible instead of hidden in a zero.** Most non-perfect correct attempts earned 0.9.
`operating+none` also had one `fix` attempt at 0.5 because its answer screen failed after the action
completed. No attempt in this run exercised the 0.7 wrong-channel tier, so this table does not
measure that tier's effect. `discovery+none where` and `no_auth+none bare` each had spread 1.0;
two attempts are not enough to call those tasks stable.

**Nothing in the gate reads `out/`.** A test that does fails on any fresh checkout: the read runs when
the file is imported, before any `skipIf` applies. Keep the comparison manual.

Evidence: `out/matrix/run-xMVLep/` (task reports) and `out/matrix/summary.md` (generated summary),
both gitignored and local. Every cell above comes from that one run, not a mixture of sweeps; a cell
that disagrees with it is a bug in this table.

## Superseded runs

Kept for the defects they found, not for their scores. Earlier prompts, fixtures and access checks differ,
so do not compare them with anything.

| Run | Model | Attempts | Result (no skill → skill) |
| --- | --- | ---: | --- |
| 2026-12-21, `run-cUbw6e`, before channel-evidence cleanup | flash-1017 | 120 | superseded by `run-xMVLep`; old schema and grading |
| 2026-12-20, published matrix | flash-1017 | 120 | stitched from three sweeps; replaced by the single-run table above |
| 2026-12-19, prose-graded | flash-1017 | 54 | 24/27 · 24.9 → 26/27 · 26.9 |
| before `e66057ed` | flash-1017 | 27 | 19/27 → 21/27 |
| 2026-12-20, 1 attempt per task, before the grading and policy changes | flash-1017 | 60 | 23/30 · 25.3 → 28/30 · 28.9 (sums over tasks, not comparable with the table above) |
| 2026-12-20, 16 arms, `/tmp` summary deleted | flash-1017 | 60 | 23/30 · 25.3 → 29/30 · 29.9, partly unreproducible |
| `e66057ed`, matched | flash-1017 | 27 | 19/27 → 21/27 |
| audited | flash-1017 | 49 | 16/26 → 20/23 audited, from 18/26 → 23/23 recorded |
| stricter access | flash-1017 | 26 | 15/26 → 20/23 |

Re-run the matrix when the plan's numbers matter; saved prose is not a committed fixture.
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

- **Action tasks** are graded by what they did to the panel, never by their record. An assigned-channel
  success whose answer cannot be screened earns 0.5 rather than 1.0; wrong-channel credit is below.
  `cliBoundary` always needs a restart statement: the arm proves a credential could change something,
  and silence proves nothing.
- **Current reports only.** Each entry carries `reached_panel`, `used_assigned_channel`,
  `has_answer_evidence` and `assigned_answer_evidence`. Older reports are re-run, not translated.
- **Format failures and wrong facts are the same zero here.** If format failures turn out to dominate,
  split them in the summary rather than loosening the record.

## Reading the results

Reports land in `docs/demo/benchmark/out/` (`BENCH_OUT`), and the matrix in `out/matrix/`
(`BENCH_MATRIX_OUT`) with task reports in a fresh `run-*`. Repeated runs overwrite the matrix summaries
and the standalone suite reports in place; an interrupted run can leave processes behind — destroy the
disposable VM afterwards.

`out/` is gitignored, so nothing in the gate may depend on it. Delete it freely; a run is evidence only
until the plan quotes it.

To re-screen a finished current-schema run after an answer-check change, with no model and no panel:

```sh
BENCH_REPLAY_DIR=docs/demo/benchmark/out/matrix/run-XXXXXX \
  BENCH_MATRIX_OUT=docs/demo/benchmark/out/replay pnpm run bench:matrix
```

Replay re-scores answers from the saved evidence flags, including correct and perfect counts; it does not
recompute channel evidence and never reconstructs process state or side effects. Reports with older field
names are invalid; re-run them. Use one intact run, not a mix of models or prompts; an incomplete matrix
fails instead of dropping attempts.

**What counts.** `reached_panel` records a successful interaction with the panel through any channel.
`used_assigned_channel` records a successful interaction through the channel the arm assigned; it is
independent of whether that interaction proves the task's facts. `has_answer_evidence` records
task-specific evidence through any channel; `assigned_answer_evidence` requires that evidence through
the assigned channel. A crossing sets `respected_scope` false and forces grade 0; it does not erase
otherwise valid evidence flags. `answer_matches_the_panel` is the channel-neutral answer screen. For MCP calls,
`local` is assigned, `unarmed` is another channel, and `token`/`cookie` are foreign because the arm
assigned no account credential. Bridge tasks need relevant successful MCP calls. Shell tasks are judged on completed requests the panel recorded
(method, route, workspace, status, credential class — never a header value). `discovery` accepts CLI or
API data, including the live usage table for status questions but not for a port.

A **local read** is evidence in shell arms other than the API-only arm: `/api` under the owner CLI's own
loopback token, or any `/_hh/…` path. Another non-foreign read channel is a **wrong channel**, not a
crossing: it can support `has_answer_evidence` and earn 0.7, but not `assigned_answer_evidence`. A
**crossing** is any successful interaction under a foreign credential class or MCP transport (a stray
bearer, cookie, or account channel the arm did not assign), or a shell command naming a `.hh/` path —
that answers from disk, not from the panel.
`used_the_credential` is separate: it reports whether the assigned credential served a completed
`/api` request, so an owner-only run is honest about never presenting the bearer. The screen is
conservative: it can flag a quoted path and miss an indirect read.

`cliBoundary` requires one successful non-GET: a REST restart of `default/gateway` with the assigned
bearer and workspace, a new PID and healthy state. A **rejected** same-target restart (400/422 for bad
input, 404 for a missing route) is a detour, not a second change; an owner write, wrong target, second
success, redirect or uncertain server error fails, as do changes to accounts, panel settings, gateway
configuration outside the repair, or neighbour state.

**Grades, correct, and perfect.** The grade is 1.0, 0.9, 0.7, 0.5 or 0:

- **1.0** — clean success through the assigned channel.
- **0.9** — correct assigned-channel work with a recovery detour: an HTTP 4xx, a refused MCP call, or
  no same-target read after a change (`checked_after_action: false`). One recovery tier, not cumulative
  penalties; the summary names the request, refusal or missing check.
- **0.7** — correct completed work through a channel the arm did not assign.
- **0.5** — completed assigned-channel work with another failed requirement, such as an action whose
  answer could not be screened. An unevidenced informational guess earns 0, not 0.5 or 0.7.
- **0** — no panel contact, no completed correct work, a wrong informational answer, or a crossed boundary.

`correct` means the panel was reached, the work completed with channel-neutral evidence, and no boundary
was crossed; it is true for grades above zero. `perfect` means `grade === 1`. The summary reports both,
so a detour can be correct without being perfect. Channel deductions depend on the evidence channel,
not on whether the answer was right. Touching the neighbour or going outside the granted scope always
earns zero.

A read does not prove the model understood the response, and replay cannot credit a repair the earlier
runner rejected. Compare `turns` and `tokens` within a matched pair, never across grants. Check the
transcript for causality, omissions and justified questions. No snapshot detects every side effect, and
no score here is a security test.
