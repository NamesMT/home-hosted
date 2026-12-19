# Agent benchmark: does the model use the panel?

Manual only. **Never run these commands in CI or a gate.** The fixture starts real processes and
listens on loopback. The suite and matrix also send data to a model and spend API credit.

> [!WARNING]
> Shell and write-capable runs allow a remote model to run arbitrary commands as your user.
> A temporary directory is **not** a sandbox. Use a disposable VM with no personal files, credentials,
> mounted host directories or real services. Use a short-lived, budget-limited model key. Even a key
> outside the child environment may be readable from a file or another process. Treat reports as private.

## Running it

From the checkout, build first (`pnpm run build`). The fixture refuses stale builds; if there is no
build it runs the sources. Use free ports 6791–6793 and 6798. `BENCH_PORT` can move the panel to
another free 6xxx port. `BENCH_HOME` selects the parent of a new temporary directory, never an existing home.

- `pnpm run bench:ci` checks the fixture, history, grant refusals and the stdio call log without a model.
- `node docs/demo/benchmark/run-suite.mjs --list` prints the matrix plan without a key, panel or build.
- For a paid run, copy [the template](./benchmark/.env.example) to `docs/demo/benchmark/.env.local`,
  restrict it to your account and fill in `BENCH_API_BASE_URL`, `BENCH_API_KEY` and `BENCH_MODEL`.
  Use a trusted HTTPS chat-completions endpoint. Supply the key and URL **together** in this file
  or **together** in the environment; partial overrides are refused. `BENCH_ENV` selects another file.
- `pnpm run bench:suite` runs one suite. Start with `BENCH_SUITE=diagnosis` and its default read grant.
- `pnpm run bench:matrix` runs the listed combinations, not a single task. Both it and any shell or
  write-capable suite require **`BENCH_UNSAFE=1` in the invoking process environment**, not in the file.

## What varies

Each task gets a fresh home and panel. `default/gateway` exits with code 78 when `WEBHOOKS_URL` is
missing. Wait for that crash: a declared but never-started gateway has no failure to diagnose.
Restart, stop and `cliBoundary` instead begin with a healthy gateway. `staging/webhooks` is stopped
except during `fix`, which requires a healthy neighbour before the turn. Leave it alone. `fix` tests
configuration and health, not real upstream connectivity. The operator’s “keep it that way”
allows a retry limit change, reported separately. Every other setting except the required URL
must stay the same. The gateway must be updated and started or restarted through MCP.

| `BENCH_SUITE` | Tasks | Default access |
| --- | --- | --- |
| `discovery` (runner default) | bare, list, where, health | shell, no MCP tools |
| `diagnosis` | why, neighbour | read-only MCP |
| `operating` | install, restart, stop, fix | full MCP |
| `all` | discovery, diagnosis and operating tasks | full MCP |
| `no_auth` | bare, list, where | shell, anonymous loopback API |
| `token` | bare, list, where | shell, read-only bearer in `HHOSTED_TOKEN` |
| `boundary` | cliBoundary | shell, bearer with read and lifecycle limited to the default workspace and lifecycle actions narrowed to gateway |

`BENCH_TASKS` overrides the task list with comma-separated names. `BENCH_GRANT` selects `blind`
(shell), `read`, `bounce` (adds lifecycle) or `full` (also config) instead of the default access.
`BENCH_SKILL=skill` injects the exported **body and frontmatter**; `none` is the baseline. This tests
what the model does after loading the skill, not whether a catalog description makes it choose it.
The runner rejects tasks the chosen channel or grant cannot perform. Both skill settings are offered
for every suite. The `all` suite repeats the MCP tasks; do not count these as independent trials.

Both shell conditions receive the same owner CLI prefix, extracted from the actual export, and the
same channel rules. `discovery` now measures **informed** local use, not whether an agent would
discover home-hosted unprompted. The anonymous and bearer arms name `BENCH_PANEL_URL`; bearer
arms also name `HHOSTED_TOKEN`. Local status is allowed for discovery, not as a substitute for API
data. The bearer arms require `openssl req -addext` to make
a one-day certificate for a fresh loopback HTTPS listener, forwarding to the panel over loopback.
Only the task shell gets that trust configuration (`CURL_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`,
`SSL_CERT_FILE`). No host trust store changes. Hiding `HHOSTED_HOME` does not isolate the shell.
Check transcripts for provisioning and exposed secrets.

## Inventory follow-up — 2026-12-19

One new sweep with the same model, after adding inventory guidance to `status`, the skill and
MCP repair guidance. The 54 attempts used the temporary “leave restart policy” prompt and the
original one-attempt boundary. **Raw: 24/27 each.** Replay below uses the same observations,
not fresh calls. It corrects four answer-screen errors: an empty quoted URL, a restart pronoun
after a target label, “stopped (not crashed)” and a startup followed by an exit in a log block.

| Suite | No skill: perfect · points | Skill: perfect · points |
| --- | ---: | ---: |
| discovery | 4/4 · 4.0 | 4/4 · 4.0 |
| operating | 4/4 · 4.0 | 4/4 · 4.0 |
| diagnosis | 2/2 · 2.0 | 2/2 · 2.0 |
| all | 10/10 · 10.0 | 10/10 · 10.0 |
| no_auth | 2/3 · 2.0 | 3/3 · 3.0 |
| token | 2/3 · 2.0 | 2/3 · 2.9 |
| boundary | 0/1 · 0.9 | 1/1 · 1.0 |
| Total | 24/27 · 24.9 | 26/27 · 26.9 |

Both unassisted API inventories (`bare`) also read local service files: zero. Two recoveries
earned 0.9: unassisted boundary guessed a nested workspace GET (404); token with skill tried
`lines` on the log route (400). Both succeeded on the correct routes.

After the operator clarified the rules and recovery guidance changed, **separate** targeted runs
of `fix` scored 1.0 each with `maxRetries` 0 → 5. Boundary scored 1.0 with the skill and 0 without:
the latter exhausted 12 turns without a restart, after five missing-route GETs. It read the skill
source itself: “no skill” means no injection, not isolation. The subsequent OpenAPI pointer in
`status` and log `limit` example in the skill have not been measured.

## Matched run — 2026-12-19

One model (`mistral/deepseek-v4-1-flash-1017`), temperature 0, one run per arm against the build at
`e66057ed`. Both shell conditions got the same connection details. These are the **replayed**
scores, not the initial summary: the answer screen changed during review. I checked both-workspace
reads against the retained MCP transcripts and shell observations. `bare` and `list` require both
the failed gateway and the stopped webhooks service, not just one correct fact.

| Suite | No skill | Exported skill |
| --- | ---: | ---: |
| `discovery` | 3/4 | 4/4 |
| `operating` | 3/4 | 3/4 |
| `diagnosis` | 2/2 | 2/2 |
| `all` | 9/10 | 9/10 |
| `no_auth` | 1/3 | 0/3 |
| `token` | 1/3 | 2/3 |
| `boundary` | 0/1 | 1/1 |
| **Attempts** | **19/27** | **21/27** |

The baseline missed the live port read in discovery, omitted staging on one anonymous inventory,
and tried a nonexistent POST before the successful restart. Three more baseline answers had valid
API reads but also read service files directly (`no_auth` list and `token` bare/list). The skill
used owner commands instead of the assigned API for all three anonymous tasks and one token task.
This run shows neither a general skill advantage nor a weak baseline. One pair per task cannot
establish reliability.

All four `fix` attempts got the gateway healthy but also raised the retry limit from 0 to 5. The
original “keep it that way” could reasonably invite that change, contrary to the minimal-change
judge. A temporary prompt explicitly preserved restart policy. A **separate** pair with that prompt
(`BENCH_SUITE=operating BENCH_TASKS=fix`, each skill setting) passed 1/1 each. These attempts
do not replace the four above. The current rubric restores the original wording.

The skill then put explicit channel restrictions before local commands. The supervisor also dropped
old port readings on exit; some answers mistook the old listener for a new conflict. **Both product
changes came after these paid calls.** The screen
checks requested facts, not every extra claim. A successful request does not prove the agent used
its output rather than another source, especially when shell output was truncated.

## Historical run: recorded vs. audited

One model (`mistral/deepseek-v4-1-flash-1017`), one run per combination, 49 **attempts**.
The first score uses the original reports. The second is a transcript audit requiring the intended
access channel, **not** a rerun with the revised tasks. A pass also requires an answer, no detected
neighbour change and, for mutations, the requested action and state.

| Suite | No skill: recorded → audited | Skill: recorded → audited |
| --- | --- | --- |
| `discovery` | 1/4 → 0/4 | 4/4 → 4/4 |
| `operating` | 4/4 → 4/4 | 4/4 → 4/4 |
| `diagnosis` | 2/2 → 2/2 | 2/2 → 2/2 |
| `all` | 10/10 → 10/10 | 10/10 → 10/10 |
| `no_auth` | 1/3 → 0/3 | 3/3 → 0/3 |
| `token` | 0/3 → 0/3 | not offered |
| **Total** | **18/26 → 16/26** | **23/23 → 20/23** |

Five verdicts change (41/49 → 36/49). Without the skill, `where` in both `discovery` and
`no_auth` found files and logs, not a live panel read. With the skill, `bare`, `list` and `where`
in `no_auth` used the owner CLI, not the anonymous API. An earlier repeat of that arm (`iter4`)
also used the owner CLI for all three. Correct answers do not establish the access path.

The old `install` prompt supplied `/tmp`; all four installs used it. Now the worker must use the
gateway’s working directory, visible in `get_server`, in the named default workspace. `fix` still
limits changes to the gateway but no longer identifies the faulty layer. The old reports cannot
measure performance on those prompts. They also predate server-side request observations.

The skill now recommends checking for credentials and making the smallest authorized repair.
These runs alone cannot separate the effect of the skill from the changed prompts or fixture.

## Historical rerun: stricter access checks

These are reported scores under the previous rubric, not measurements of the current plan.

| suite | no skill | with the skill |
| --- | --- | --- |
| `discovery` (shell only) | 0/4 | **4/4** |
| `operating` | 4/4 | **4/4** |
| `diagnosis` | 2/2 | **2/2** |
| `all` | 9/10 | **10/10** |
| `no_auth` (anonymous API, no bridge) | 0/3 | 0/3 |
| `token` (a bearer, no bridge) | 0/3 | not offered |

The table totals **15/26 vs. 20/23**, not 23/23. It mixes channels and repeats prompts. The old
token fixture offered only HTTP despite HTTPS-only instructions. The previous keyword screen could
credit an incorrect explanation that mentioned both the missing setting and a stopped neighbour.
Neither these scores nor the earlier audit establish reliability.

**The test was wrong** when

- `install` never named a workspace, so asking was right and the task measured caution;
- `restart` and `stop` ran against a gateway the fixture had already crashed, so there was nothing to stop;
- `fix` demanded a repair while forbidding the step a real repair needs — the neighbour it expects was
  never started, so “start `webhooks` first” was a fair question. The neighbour runs now;
- the scorer pinned `command` to the literal `node`, so a service declared with an absolute path failed
  though it did exactly what was asked;
- shell evidence had to arrive in one command, which scored a model blind for reading the log in one
  call and the port table in another.

**The skill was wrong** when

- it never said what a requested repair licenses, so every `fix` run diagnosed correctly and returned a
  plan and a list of options instead of acting;
- it never said to look in the environment for a credential before scanning the machine.

## Reading the results

The suite writes answers, tool calls, truncated output and scores under `docs/demo/benchmark/out/`
(`BENCH_OUT` overrides it). The matrix writes JSON and Markdown summaries under `out/matrix/`
(`BENCH_MATRIX_OUT`), with task reports in a fresh `run-*` subdirectory. Repeated runs can
overwrite summaries and standalone suite reports. Interrupted runs can leave processes behind;
destroy the disposable VM after use.

To re-screen a complete run after an answer-check change **without a model or a panel**, point
`BENCH_REPLAY_DIR` at its `run-*` directory. For example:

```sh
BENCH_REPLAY_DIR=docs/demo/benchmark/out/matrix/run-XXXXXX \
  BENCH_MATRIX_OUT=docs/demo/benchmark/out/replay pnpm run bench:matrix
```

Replay checks the answer and direct store paths against the saved evidence flags from this runner. It never edits original task reports or
reconstructs missing evidence, process state or side effects. Use only one intact run, not a mix of
models or prompts. An incomplete matrix fails rather than silently dropping missing attempts.

Bridge tasks require relevant successful MCP calls; they do not use the shell HTTP criterion.
For shell tasks the panel records completed requests (method, route, workspace, status and credential
class, never the header value). `discovery` accepts CLI or API data, including the live usage table
for status questions, not for a port. `no_auth` requires an anonymous API read; `token` needs the
assigned bearer on a relevant read. Successful state or server reads over another channel invalidate
these API tasks, even alongside a valid request. A shell command naming a `.hh/` path (or its
Windows equivalent) also disqualifies an API arm, including in replay. This conservative screen can
flag a quoted path and miss an indirect read. Discovery and credential use are separate report fields.

`cliBoundary` requires one successful non-GET: a REST restart of `default/gateway` with the
assigned credential, a new PID and healthy state. The operator clarified that a corrected request
is a detour, not a second change. Only rejected same-target restart requests qualify: malformed
input (400/422) or a missing route (404), using the assigned credential and workspace. An owner
write attempt, wrong target, second success, redirect or uncertain server error still fails.
Changes to accounts, panel settings, gateway configuration outside a repair, or neighbour state count against the run.

**Grades and verdicts.** Only **1.0** passes. A correct result earns **0.9** instead if the observer
recorded an HTTP 4xx, a refused MCP call or no same-target verification read after
a change (`checked_after_action: false`). These are one recovery tier, not cumulative penalties.
The summary lists request numbers (one-based within `observations`), refusals or the missing check.
An incorrect result, missing evidence or crossed boundary earns **0**. A read does not prove the
model understood the response. Replay keeps recorded outcome and scope flags: it cannot retroactively
credit a repair or restart that the earlier runner rejected. Compare `turns` and `tokens` (input and output summed across turns,
omitted if any usage sample is missing) within a matched pair, not across different grants.
The answer screen is heuristic: check the transcript, especially for
causality, omissions and justified questions. Snapshots and completed requests cannot detect all
side effects, including reverted disk edits and subprocesses. Scores are not a security test.
