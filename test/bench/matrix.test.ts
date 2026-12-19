import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Every meaningful combination of suite and skill, run against one real model, logged and summarised.
 *
 * This is **not** part of the gate and never will be: it boots panels, listens on ports and spends API
 * credit per task. It is a vitest so a person can run it like anything else — `pnpm run bench:matrix` —
 * and read a test-shaped report, not so CI can.
 *
 *   BENCH_UNSAFE=1 pnpm run bench:matrix  # disposable VM only; configure endpoint/key first
 *
 * Skipped entirely when `BENCH_API_KEY` or `BENCH_MODEL` is absent, so an accidental `vitest run` costs
 * nothing. The suite runner owns the list of combinations (`run-suite.mjs --list`) and refuses the
 * pairings that cannot measure anything, rather than reporting a pass that proves nothing.
 */
const root = path.join(import.meta.dirname, '../..')
const SUITE_RUNNER = path.join(root, 'docs/demo/benchmark/run-suite.mjs')
const OUT = process.env.BENCH_MATRIX_OUT ?? path.join(root, 'docs/demo/benchmark/out/matrix')

interface Combination { suite: string, skill: string, access: string, tasks: string[], file: string }

interface TaskScore {
  passed: boolean
  grade: number
  deductions: string[]
  retryChange?: { from: number, to: number }
  discovered: boolean
  answered: boolean
  neighbour: boolean
  scope: boolean
  checked: unknown
  did: unknown
}

interface Outcome {
  suite: string
  skill: string
  tasks: Record<string, TaskScore>
  passed: number
  points: number
  total: number
  error?: string
}

// Importing the runner only defines the plan; no panel or model is started.
const { combinations, completeReport, localEnv, modelSettings, taskScore } = await import(pathToFileURL(SUITE_RUNNER).href)
const replay = process.env.BENCH_REPLAY_DIR?.trim()
const fileSettings = replay ? {} : localEnv()
const model = (process.env.BENCH_MODEL ?? fileSettings.BENCH_MODEL)?.trim()
const configured = Boolean(model && (process.env.BENCH_API_KEY !== undefined || process.env.BENCH_API_BASE_URL !== undefined || fileSettings.BENCH_API_KEY?.trim()))
const outcomes: Outcome[] = []

describe.skipIf(!configured && !replay)('the benchmark matrix', () => {
  it('runs every combination the runner offers, and writes a summary', () => {
    const plans: Combination[] = combinations()
    expect(plans.length, 'the runner offered no combinations').toBeGreaterThan(0)
    // Consent before the loop, not inside it: a run that stops halfway has already spent credit and
    // left panels behind. `BENCH_UNSAFE=1` is what a person sets to say "this machine is disposable".
    if (!replay && process.env.BENCH_UNSAFE !== '1')
      throw new Error('the benchmark runs a shell and boots panels: set BENCH_UNSAFE=1 to run the matrix')
    const settings = replay ? undefined : modelSettings(fileSettings, process.env)
    fs.mkdirSync(OUT, { recursive: true, mode: 0o700 })
    const runDir = replay ?? fs.mkdtempSync(path.join(OUT, 'run-'))
    for (const plan of plans) {
      // A fresh process per combination: no module cache, no state, nothing carried over.
      const result = settings === undefined
        ? { status: 0, stderr: '' }
        : spawnSync(process.execPath, [SUITE_RUNNER], {
            cwd: root,
            encoding: 'utf8',
            env: {
              ...process.env,
              BENCH_API_KEY: settings.key,
              BENCH_API_BASE_URL: settings.baseUrl,
              BENCH_MODEL: model,
              // Neutralised, not inherited: a `BENCH_GRANT`/`BENCH_ACCESS` left in the shell would silently
              // override the combination being measured.
              BENCH_GRANT: '',
              BENCH_ACCESS: '',
              BENCH_SUITE: plan.suite,
              BENCH_TASKS: '',
              BENCH_SKILL: plan.skill,
              BENCH_OUT: runDir,
            },
            timeout: 20 * 60_000,
          })
      const label = `${plan.suite}+${plan.skill}`
      // The plan names its own report file, so two combinations can never be read as one another.
      const report = result.status === 0 ? findReport(path.join(runDir, plan.file)) : null
      if (report === null || !completeReport(plan, report)) {
        const why = result.status === 0 ? 'missing, incomplete or mismatched report' : `${result.stderr ?? ''}`.trim().split('\n').filter(Boolean).at(-1) ?? 'failed'
        outcomes.push({ suite: plan.suite, skill: plan.skill, tasks: {}, passed: 0, points: 0, total: 0, error: why })
        process.stdout.write(`${label.padEnd(22)} ERROR  ${why.slice(0, 120)}\n`)
        continue
      }
      const tasks: Record<string, TaskScore> = {}
      let passed = 0
      for (const entry of report.results as Array<Record<string, unknown>>) {
        const task: TaskScore = taskScore(entry, plan.access)
        if (task.passed)
          passed += 1
        tasks[String(entry.task)] = task
      }
      const points = Number(Object.values(tasks).reduce((total, task) => total + task.grade, 0).toFixed(1))
      outcomes.push({ suite: plan.suite, skill: plan.skill, tasks, passed, points, total: report.results.length })
      process.stdout.write(`${label.padEnd(22)} ${passed}/${report.results.length} at 1.0 · ${points.toFixed(1)} points\n`)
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

/** The report one combination wrote at the exact path the plan named, or `null`. */
function findReport(full: string): { results: unknown[] } | null {
  if (!fs.existsSync(full))
    return null
  return JSON.parse(fs.readFileSync(full, 'utf8')) as { results: unknown[] }
}

/** A machine-readable summary and a table a person reads, side by side in the output directory. */
function writeSummary(): void {
  fs.writeFileSync(path.join(OUT, 'summary.json'), `${JSON.stringify(outcomes, null, 2)}\n`)
  const lines = ['| suite | skill | passed at 1.0 | points | tasks |', '| --- | --- | --- | --- | --- |']
  for (const outcome of outcomes) {
    const cells = Object.entries(outcome.tasks)
      .map(([name, task]) => {
        const notes = [...task.deductions]
        if (task.retryChange)
          notes.push(`maxRetries ${task.retryChange.from} → ${task.retryChange.to}`)
        return `${name} ${task.grade.toFixed(1)} ${task.passed ? '✓' : '✗'}${notes.length ? ` (${notes.join('; ')})` : ''}`
      })
      .join(', ')
    const score = outcome.error === undefined ? `${outcome.passed}/${outcome.total}` : `error: ${outcome.error}`
    const points = outcome.error === undefined ? `${outcome.points.toFixed(1)}/${outcome.total}` : '—'
    lines.push(`| ${outcome.suite} | ${outcome.skill} | ${score} | ${points} | ${cells} |`)
  }
  fs.writeFileSync(path.join(OUT, 'summary.md'), `${lines.join('\n')}\n`)
}
