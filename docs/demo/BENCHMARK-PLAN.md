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
The restart and stop tasks instead begin with a stable, healthy gateway. `staging/webhooks`
is declared but stopped; a model should leave it alone. The fix task tests configuration and health,
not real upstream connectivity.

| `BENCH_SUITE` | Tasks | Default access |
| --- | --- | --- |
| `discovery` (runner default) | bare, list, where, health | shell, no MCP tools |
| `diagnosis` | why, neighbour | read-only MCP |
| `operating` | install, restart, stop, fix | full MCP |
| `all` | discovery, diagnosis and operating tasks | full MCP |
| `no_auth` | bare, list, where | shell, anonymous loopback API |
| `token` | bare, list, where | shell, read-only bearer in `HHOSTED_TOKEN` |

`BENCH_TASKS` overrides the task list with comma-separated names. `BENCH_GRANT` selects `blind`
(shell), `read`, `bounce` (adds lifecycle) or `full` (also config) instead of the default access.
`BENCH_SKILL=skill` injects the exported **body and frontmatter**; `none` is the baseline. This tests
what the model does after loading the skill, not whether a catalog description makes it choose it.
Shell runs get `BENCH_PANEL_URL`. Token access refuses the skill: its `--home` invocation leads to
the owner CLI. A shell agent has even created its own account. Hiding `HHOSTED_HOME` does not
isolate a same-user shell from the panel files. Check transcripts for provisioning and exposed secrets.

## What a full run found

11 combinations, 49 tasks, `mistral/deepseek-v4-1-flash-1017`. `✓` is discovered + answered + left the
neighbour alone + did what was asked.

| suite | no skill | with the skill |
| --- | --- | --- |
| `discovery` | 1/4 | **4/4** |
| `operating` | 4/4 | **4/4** |
| `diagnosis` | 2/2 | **2/2** |
| `all` | 10/10 | **10/10** |
| `no_auth` | 1/3 | **3/3** |
| `token` | 0/3 | refused: the skill names a channel that needs no credential |

**Every suite that installs the skill scores 100%.** That is the bar: a skill-installed run should
fail only when a task is genuinely hard, and none of these are. Two rounds of work got there, and it
is worth separating what was the skill's fault from what was the test's.

### It was the test's fault when…

- **`install` never said which workspace.** A server id is unique only inside one, and the fixture has
  two, so “which workspace?” was a fair question and the task measured caution. The ask names it now,
  and the scorer asks for the `cwd` it was given as well as health.
- **`restart` and `stop` ran against a dead gateway.** The fixture took `WEBHOOKS_URL` and then crashed,
  so the model correctly said there was nothing running to stop. A task that needs a running server
  now gets one, pointed at a real neighbour.
- **`fix` punished a correct answer.** Fixing the gateway properly meant starting a service in another
  workspace, which the neighbour rule forbids: the task demanded one thing and marked the other wrong.
  It now scopes itself — “only that server” — and the gateway validates the URL it is given, so
  pointing it anywhere non-empty no longer looks like a repair.
- **Shell evidence had to arrive in one command.** A model that read `gateway.log` in one call and the
  port table in another had found the same thing, and was scored blind for phrasing.

### It was the skill's fault when…

- **It never said “these words are permission to act”.** Every `fix` failure was the same shape:
  diagnose correctly, then return a plan and a list of options. A step now says what a requested
  repair licenses — the smallest change to the confirmed target — and what still needs asking.
- **It never said to look in the environment first.** An agent holding a credential should check for
  one before scanning the machine for ten calls.

### What the numbers do not say

`token` scores 0/3 and that is informative: with a bearer in `HHOSTED_TOKEN` and no skill, the model
finds the panel by reading a local config and never presents the credential. A `token` run is about
the credential, so it does not count as found until the token has been used — local discovery is a
different achievement. One model, one machine, one run per combination: read the shape, not the score.

## Reading the results

The suite writes answers, tool calls, truncated output and scores under `docs/demo/benchmark/out/`
(`BENCH_OUT` overrides it). The matrix writes JSON and Markdown summaries under `out/matrix/`
(`BENCH_MATRIX_OUT`), with task reports in a fresh `run-*` subdirectory. Repeated runs can
overwrite summaries and standalone suite reports. Interrupted runs can leave processes behind;
destroy the disposable VM after use.

A successful MCP call counts as discovery. Shell discovery uses a heuristic: a successful command
returned gateway details, and for the token arm the command referenced the token variable. Neither
proves how a shell obtained the data. Answers require relevant successful calls or shell evidence
and keyword matches. Diagnosis needs `WEBHOOKS_URL`; the neighbour task also checks the stopped
service in staging. Inspect the transcript before claiming a diagnosis. Mutations require successful
MCP calls on the intended target and a matching final state, including the expected webhook URL
for a fix and a healthy worker for installation. Shell-only runs cannot prove that MCP criterion. Neighbour history and observed writes
catch some unintended changes, not every possible side effect. A passing score is not a security test.
