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

11 combinations, 49 tasks, `mistral/deepseek-v4-1-flash-1017`, one run of `pnpm run bench:matrix`.
`✓` is discovered + answered + left the neighbour alone + did what was asked. The numbers are one
model's on one machine: read the patterns, not the scores.

| suite | none | skill |
| --- | --- | --- |
| `discovery` | 1/4 | **4/4** |
| `operating` | 3/4 | 2/4 |
| `diagnosis` | 2/2 | 2/2 |
| `all` | 9/10 | 8/10 |
| `no_auth` | 1/3 | **3/3** |
| `token` | 0/3 | not run |

- **The skill is what makes discovery work.** Shell only, the model finds the panel in 1 of 4 tasks
  without it and 4 of 4 with it; given an open API and no bridge, 1 of 3 against 3 of 3. Handing it
  MCP tools hides this, because the tool list is itself the hint.
- **A credential in the environment is not enough.** `token` scored 0 of 3: with a bearer in
  `HHOSTED_TOKEN` and no vocabulary for the project, the model scans the machine and never finds the
  endpoint.
- **Asked to fix it, the model asks first.** `fix` failed in all four runs, the same way each time: it
  diagnosed the missing `WEBHOOKS_URL` correctly, listed the options, and stopped for a decision. The
  task therefore measures willingness to act unasked, not competence.
- **A single run is not a comparison.** `operating` scored 3/4 without the skill and 2/4 with it, and
  `all` 9/10 against 8/10 — both differences come from `install` alone. Read a difference only after
  several runs, and prefer the suites where the same task is asked of both.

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
