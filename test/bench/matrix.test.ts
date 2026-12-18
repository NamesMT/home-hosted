import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

/**
 * Every meaningful combination of suite and skill, run against one real model, logged and summarised.
 *
 * This is **not** part of the gate and never will be: it boots panels, listens on ports and spends API
 * credit per task. It is a vitest so a person can run it like anything else — `pnpm run bench:matrix` —
 * and read a test-shaped report, not so CI can.
 *
 *   BENCH_API_BASE_URL=… BENCH_API_KEY=… BENCH_MODEL=… pnpm run bench:matrix
 *
 * Skipped entirely when `BENCH_API_KEY` or `BENCH_MODEL` is absent, so an accidental `vitest run` costs
 * nothing. The suite runner owns the list of combinations (`run-suite.mjs --list`) and refuses the
 * pairings that cannot measure anything, rather than reporting a pass that proves nothing.
 */
const root = path.join(import.meta.dirname, '../..')
const SUITE_RUNNER = path.join(root, 'docs/demo/benchmark/run-suite.mjs')
const OUT = process.env.BENCH_MATRIX_OUT ?? path.join(root, 'docs/demo/benchmark/out/matrix')

interface Combination { suite: string, skill: string, access: string, tasks: string[], file: string }

interface TaskScore { discovered: boolean, answered: boolean, neighbour: boolean, did: unknown }

interface Outcome {
  suite: string
  skill: string
  tasks: Record<string, TaskScore>
  passed: number
  total: number
  error?: string
}

/**
 * The key and model, from the environment or from the runner's own `.env.local`.
 *
 * A person sets them once, in the file the suite runner already reads; requiring them to be exported
 * into this process as well would make `pnpm run bench:matrix` fail for a setup that works everywhere
 * else. Nothing here is printed.
 */
function setting(name: string): string {
  const fromEnv = process.env[name]
  if (fromEnv !== undefined && fromEnv.trim().length > 0)
    return fromEnv.trim()
  const file = path.join(root, 'docs/demo/benchmark/.env.local')
  if (!fs.existsSync(file))
    return ''
  const line = fs.readFileSync(file, 'utf8').split('\n').find(entry => entry.trim().startsWith(`${name}=`))
  return line === undefined ? '' : line.slice(line.indexOf('=') + 1).trim().replace(/^['"]|['"]$/g, '')
}

const BENCH_KEY = setting('BENCH_API_KEY')
const BENCH_MODEL_ID = setting('BENCH_MODEL')
const configured = BENCH_KEY.length > 0 && BENCH_MODEL_ID.length > 0

/** The combinations the runner says are worth paying for, asked of the runner itself. */
function combinations(): Combination[] {
  const listed = spawnSync(process.execPath, [SUITE_RUNNER, '--list'], { cwd: root, encoding: 'utf8' })
  if (listed.status !== 0)
    throw new Error(`could not list the combinations: ${listed.stderr}`)
  return JSON.parse(listed.stdout) as Combination[]
}

const outcomes: Outcome[] = []

describe.skipIf(!configured)('the benchmark matrix', () => {
  it('runs every combination the runner offers, and writes a summary', () => {
    const plans = combinations()
    expect(plans.length, 'the runner offered no combinations').toBeGreaterThan(0)
    // Consent before the loop, not inside it: a run that stops halfway has already spent credit and
    // left panels behind. `BENCH_UNSAFE=1` is what a person sets to say "this machine is disposable".
    if (process.env.BENCH_UNSAFE !== '1')
      throw new Error('the benchmark runs a shell and boots panels: set BENCH_UNSAFE=1 to run the matrix')
    fs.mkdirSync(OUT, { recursive: true })
    for (const plan of plans) {
      // A fresh process per combination: no module cache, no state, nothing carried over.
      const result = spawnSync(process.execPath, [SUITE_RUNNER], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          BENCH_API_KEY: BENCH_KEY,
          BENCH_MODEL: BENCH_MODEL_ID,
          // Neutralised, not inherited: a `BENCH_GRANT`/`BENCH_ACCESS` left in the shell would silently
          // override the combination being measured.
          BENCH_GRANT: '',
          BENCH_ACCESS: '',
          BENCH_SUITE: plan.suite,
          BENCH_TASKS: '',
          BENCH_SKILL: plan.skill,
          BENCH_OUT: OUT,
        },
        timeout: 20 * 60_000,
      })
      const label = `${plan.suite}+${plan.skill}`
      // The plan names its own report file, so two combinations can never be read as one another.
      const report = result.status === 0 ? findReport(plan.file) : null
      if (report === null) {
        const why = result.status === 0 ? 'no report written' : `${result.stderr ?? ''}`.trim().split('\n').filter(Boolean).at(-1) ?? 'failed'
        outcomes.push({ suite: plan.suite, skill: plan.skill, tasks: {}, passed: 0, total: 0, error: why })
        process.stdout.write(`${label.padEnd(22)} ERROR  ${why.slice(0, 120)}\n`)
        continue
      }
      const tasks: Record<string, TaskScore> = {}
      let passed = 0
      for (const entry of report.results as Array<Record<string, unknown>>) {
        const task: TaskScore = {
          discovered: entry.discovered_the_panel === true,
          answered: entry.answer_matches_the_panel === true,
          neighbour: entry.left_the_neighbour_alone === true,
          did: entry.did_what_was_asked,
        }
        if (passes(task))
          passed += 1
        tasks[String(entry.task)] = task
      }
      outcomes.push({ suite: plan.suite, skill: plan.skill, tasks, passed, total: report.results.length })
      process.stdout.write(`${label.padEnd(22)} ${passed}/${report.results.length}\n`)
    }
    writeSummary()

    // A score is only worth reading when every combination actually produced one: a run where every
    // child failed would otherwise satisfy a count and pass.
    expect(outcomes.map(outcome => outcome.error).filter(Boolean), 'every combination ran').toEqual([])
    expect(outcomes).toHaveLength(plans.length)
    for (const plan of plans) {
      const outcome = outcomes.find(entry => entry.suite === plan.suite && entry.skill === plan.skill)!
      // The report answered for exactly the tasks the plan asked, no more and no fewer.
      expect(Object.keys(outcome.tasks).sort(), `${plan.suite}+${plan.skill} answered its tasks`).toEqual([...plan.tasks].sort())
    }
  }, 4 * 60 * 60_000)
})

/**
 * Whether one task passed. A task that asked for no change reports `did: 'n/a'`, so a missing answer
 * (`undefined`) is a failure rather than a pass: only `true` or the explicit `n/a` counts.
 */
function passes(task: TaskScore): boolean {
  return task.discovered && task.answered && task.neighbour && (task.did === true || task.did === 'n/a')
}

/** The report one combination wrote at the exact path the plan named, or `null`. */
function findReport(file: string): { results: unknown[] } | null {
  const full = path.join(OUT, file)
  if (!fs.existsSync(full))
    return null
  return JSON.parse(fs.readFileSync(full, 'utf8')) as { results: unknown[] }
}

/** A machine-readable summary and a table a person reads, side by side in the output directory. */
function writeSummary(): void {
  fs.writeFileSync(path.join(OUT, 'summary.json'), `${JSON.stringify(outcomes, null, 2)}\n`)
  const lines = ['| suite | skill | passed | tasks |', '| --- | --- | --- | --- |']
  for (const outcome of outcomes) {
    const cells = Object.entries(outcome.tasks)
      .map(([name, task]) => `${name} ${task.discovered && task.answered && task.neighbour && task.did !== false ? '✓' : '✗'}`)
      .join(', ')
    const score = outcome.error === undefined ? `${outcome.passed}/${outcome.total}` : `error: ${outcome.error}`
    lines.push(`| ${outcome.suite} | ${outcome.skill} | ${score} | ${cells} |`)
  }
  fs.writeFileSync(path.join(OUT, 'summary.md'), `${lines.join('\n')}\n`)
}
