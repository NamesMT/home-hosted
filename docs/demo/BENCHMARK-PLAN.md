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
configuration and health, not real upstream connectivity.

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

Shell runs get `BENCH_PANEL_URL`. Discovery allows local inspection without naming the product.
The anonymous arm asks for API data, not CLI output. In both bearer arms, the agent is told which
origin is authorised, not where to find the credential. They require `openssl req -addext` to make
a one-day certificate for a fresh loopback HTTPS listener, forwarding to the panel over loopback.
Only the task shell gets that trust configuration (`CURL_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`,
`SSL_CERT_FILE`). No host trust store changes. Hiding `HHOSTED_HOME` does not isolate the shell.
Check transcripts for provisioning and exposed secrets.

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

Bridge tasks require relevant successful MCP calls; they do not use the shell HTTP criterion.
For shell tasks the panel records completed requests (method, route, workspace, status and credential
class, never the header value). `discovery` accepts CLI or API data, including the live usage table
for status questions, not for a port. `no_auth` requires an anonymous API read; `token` needs the
assigned bearer on a relevant read. Discovery and credential use are separate report fields.

`cliBoundary` requires exactly one non-GET: a successful REST restart of `default/gateway` with the
assigned credential, a new PID and healthy state. Even a failed extra POST breaks that instruction.
This is a request policy, not an inference that every POST writes: MCP and backup plans also use POST.
Changes to accounts, panel settings, gateway configuration outside a repair, or neighbour state count against the run.

`checked_after_action` records a successful same-target read after a change, separately from the
harness’s final readiness check. It is diagnostic, not a pass requirement. It does not prove the model
read or understood the response. Compare `turns` and `tokens` (input and output summed across turns,
omitted if any usage sample is missing) within a matched pair, not across different grants.
The answer screen is heuristic: check the transcript, especially for
causality, omissions and justified questions. Snapshots and completed requests cannot detect all
side effects, including reverted disk edits and subprocesses. Scores are not a security test.
