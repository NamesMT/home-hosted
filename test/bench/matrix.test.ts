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

interface Combination { suite: string, skill: string, access: string, tasks: string[], runs: number, file: string }

interface TaskScore {
  correct: boolean
  perfect: boolean
  grade: number
  deductions: string[]
  retryChange?: { from: number, to: number }
  reached: boolean
  assigned: boolean
  answered: boolean
  neighbour: boolean
  scope: boolean
  checked: unknown
  did: unknown
}

/** Every attempt of one task: the mean is the score, the grades say how much it moved. */
interface TaskAttempts { grades: number[], correct: number, perfect: number }

interface Outcome {
  suite: string
  skill: string
  /** Per task: each attempt's grade, and how many were correct or perfect. */
  tasks: Record<string, TaskAttempts>
  /** Attempts per task in this arm; the divisor for both means. */
  attempts: number
  /** Mean correct answers over the attempts, one decimal. */
  correct: number
  /** Mean perfect answers over the attempts, one decimal. */
  perfect: number
  /** Mean points over the attempts, one decimal. */
  points: number
  /** Attempts, not tasks: what the mean is divided by. */
  total: number
  /** Per task, best grade minus worst: `0` is a task every attempt agreed on. */
  spread: Record<string, number>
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
    // `BENCH_RUNS` on the matrix decides how many attempts each combination gets; without this the
    // default would win and a five-attempt run would silently be two.
    const requested = Number(process.env.BENCH_RUNS ?? combinations()[0]?.runs ?? 2)
    const plans: Combination[] = combinations().map((plan: Combination) => ({ ...plan, runs: requested }))
    expect(plans.length, 'the runner offered no combinations').toBeGreaterThan(0)
    // Consent before the loop, not inside it: a run that stops halfway has already spent credit and
    // left panels behind. `BENCH_UNSAFE=1` is what a person sets to say "this machine is disposable".
    if (!replay && process.env.BENCH_UNSAFE !== '1')
      throw new Error('the benchmark runs a shell and boots panels: set BENCH_UNSAFE=1 to run the matrix')
    const settings = replay ? undefined : modelSettings(fileSettings, process.env)
    fs.mkdirSync(OUT, { recursive: true, mode: 0o700 })
    const runDir = replay ?? fs.mkdtempSync(path.join(OUT, 'run-'))
    for (const plan of plans) {
      // A replay of a run that predates repetition keeps its own attempt count.
      const runs = replay === undefined ? plan.runs : (findReport(path.join(runDir, plan.file))?.runs ?? 1)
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
              BENCH_RUNS: String(runs),
              BENCH_OUT: runDir,
            },
            timeout: 20 * 60_000,
          })
      const label = `${plan.suite}+${plan.skill}`
      // The plan names its own report file, so two combinations can never be read as one another.
      const report = result.status === 0 ? findReport(path.join(runDir, plan.file)) : null
      // The arm is asked for the attempts this report holds: a replayed run may predate repetition.
      if (report === null || !completeReport({ ...plan, runs }, report)) {
        const why = result.status === 0 ? 'missing, incomplete or mismatched report' : `${result.stderr ?? ''}`.trim().split('\n').filter(Boolean).at(-1) ?? 'failed'
        outcomes.push({ suite: plan.suite, skill: plan.skill, tasks: {}, attempts: plan.runs, correct: 0, perfect: 0, points: 0, total: 0, spread: {}, error: why })
        process.stdout.write(`${label.padEnd(22)} ERROR  ${why.slice(0, 120)}\n`)
        continue
      }
      const outcome = aggregate(plan.suite, plan.skill, report.results as Array<Record<string, unknown>>, (report.runs as number | undefined) ?? (runs as number), plan.access)
      outcomes.push(outcome)
      const cells = Object.entries(outcome.tasks).map(([name, task]) => `${name} ${task.correct}/${task.grades.length} correct, ${task.perfect} perfect`).join(' ')
      process.stdout.write(`${label.padEnd(22)} ${outcome.correct.toFixed(1)} correct · ${outcome.perfect.toFixed(1)} perfect · ${outcome.points.toFixed(1)} mean points · ${describeSpread(outcome)}\n`)
      process.stdout.write(`${''.padEnd(22)} ${cells}\n`)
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
export function findReport(full: string): { results: unknown[], runs?: number } | null {
  if (!fs.existsSync(full))
    return null
  return JSON.parse(fs.readFileSync(full, 'utf8')) as { results: unknown[], runs?: number }
}

/** One arm's attempts, scored and averaged. The means divide by attempts; the spread is per task. */
export function aggregate(suite: string, skill: string, entries: Array<Record<string, unknown>>, attempts: number, access: string): Outcome {
  const tasks: Record<string, TaskAttempts> = {}
  let points = 0
  let correct = 0
  let perfect = 0
  for (const entry of entries) {
    const score = taskScore(entry, access) as TaskScore
    const name = String(entry.task)
    tasks[name] ??= { grades: [], correct: 0, perfect: 0 }
    tasks[name].grades.push(score.grade)
    points += score.grade
    if (score.correct) {
      tasks[name].correct += 1
      correct += 1
    }
    if (score.perfect) {
      tasks[name].perfect += 1
      perfect += 1
    }
  }
  const spread = Object.fromEntries(Object.entries(tasks).map(([name, task]) => [name, Math.max(...task.grades) - Math.min(...task.grades)]))
  return { suite, skill, tasks, attempts, correct: Number((correct / attempts).toFixed(1)), perfect: Number((perfect / attempts).toFixed(1)), points: Number((points / attempts).toFixed(1)), total: entries.length, spread }
}

/** `0` means every attempt agreed; one attempt cannot say either way, so it never reads as agreement. */
function describeSpread(outcome: Outcome): string {
  if (outcome.error !== undefined)
    return 'spread —'
  if (outcome.attempts < 2)
    return 'spread n/a (one attempt)'
  const varied = Object.entries(outcome.spread).filter(([, distance]) => distance > 0)
  return varied.length === 0 ? 'spread 0 (every attempt agreed)' : `spread ${varied.map(([name, distance]) => `${name} ${distance.toFixed(1)}`).join(', ')}`
}

/**
 * A machine-readable summary and a table a person reads, side by side in the output directory.
 *
 * The header says whether these numbers were re-graded by a later scorer: a saved run is only
 * re-scored when someone replays it, so the summary can be older than the code that reads it.
 */
function writeSummary(): void {
  fs.writeFileSync(path.join(OUT, 'summary.json'), `${JSON.stringify(outcomes, null, 2)}\n`)
  const source = replay === undefined ? 'graded when the run finished' : `replayed from ${path.basename(replay)} on ${new Date().toISOString()}`
  const attempts = [...new Set(outcomes.map(outcome => outcome.attempts))].sort((left, right) => left - right)
  const lines = [
    `<!-- ${source} -->`,
    '',
    `Means are per task over ${attempts.join(' or ')} attempts; spread is best minus worst grade, over the tasks that varied.`,
    '',
    '| suite | skill | correct | perfect | mean points | spread | per task (correct/attempts, perfect, grades) |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const outcome of outcomes) {
    const cells = Object.entries(outcome.tasks)
      .map(([name, task]) => {
        const grades = task.grades.map(grade => grade.toFixed(1)).join(' ')
        return `${name} ${task.correct}/${task.grades.length} correct, ${task.perfect} perfect (${grades})`
      })
      .join(', ')
    // The numerator is a mean grade below 1.0, so the denominator is the arm's task count, per attempt.
    const correct = outcome.error === undefined ? `${outcome.correct.toFixed(1)} of ${Object.keys(outcome.tasks).length}` : `error: ${outcome.error}`
    const perfect = outcome.error === undefined ? `${outcome.perfect.toFixed(1)} of ${Object.keys(outcome.tasks).length} at 1.0` : '—'
    const points = outcome.error === undefined ? outcome.points.toFixed(1) : '—'
    const spread = outcome.error === undefined ? (outcome.attempts < 2 ? 'n/a (one attempt)' : Object.entries(outcome.spread).filter(([, distance]) => distance > 0).map(([name, distance]) => `${name} ${distance.toFixed(1)}`).join(', ') || '0 (agreed)') : '—'
    lines.push(`| ${outcome.suite} | ${outcome.skill} | ${correct} | ${perfect} | ${points} | ${spread} | ${cells} |`)
  }
  fs.writeFileSync(path.join(OUT, 'summary.md'), `${lines.join('\n')}\n`)
}
