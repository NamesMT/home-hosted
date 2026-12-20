import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const plan = fs.readFileSync(fileURLToPath(new URL('../../docs/demo/BENCHMARK-PLAN.md', import.meta.url)), 'utf8')

/** A row of the results table: one arm per cell, each a mean perfect count and a mean of points. */
interface Row { suite: string, tasks: number, none: number[], skill: number[] }

/** Attempts per task, stated once above the table rather than in every cell. */
const attempts = Number(/(\d+) attempts/.exec(plan)?.[1] ?? 2)

function table(): Row[] {
  const rows: Row[] = []
  for (const match of plan.matchAll(/^\| ([a-z_]+) \| (\d+) \| (\d+(?:\.\d)?) · (\d+\.\d) \| (\d+(?:\.\d)?) · (\d+\.\d) \|$/gm))
    rows.push({ suite: match[1]!, tasks: Number(match[2]), none: [Number(match[3]), Number(match[4])], skill: [Number(match[5]), Number(match[6])] })
  return rows
}

describe('the published benchmark matrix', () => {
  const rows = table()

  it('has a row for every arm the runner offers', async () => {
    const runner = '../../docs/demo/benchmark/run-suite.mjs'
    const { combinations } = await import(runner) as { combinations: () => { suite: string }[] }
    const suites = [...new Set(combinations().map(arm => arm.suite))]
    expect(rows.map(row => row.suite).sort()).toEqual(suites.sort())
  })

  /** A mean above the task count, or more perfect answers than tasks, cannot come from a run. */
  it('states no impossible cell', () => {
    for (const row of rows) {
      for (const [skill, cell] of Object.entries({ none: row.none, skill: row.skill }) as [string, number[]][]) {
        const [perfect, points] = cell as [number, number]
        expect(points, `${row.suite} ${skill} points`).toBeGreaterThanOrEqual(perfect)
        expect(points, `${row.suite} ${skill} ceiling`).toBeLessThanOrEqual(row.tasks)
        expect(perfect, `${row.suite} ${skill} perfect`).toBeLessThanOrEqual(row.tasks)
      }
    }
  })
})

const recorded = fileURLToPath(new URL('../../docs/demo/benchmark/out/matrix/summary.json', import.meta.url))

describe.skipIf(!fs.existsSync(recorded))('the published matrix against the saved run', () => {
  const outcomes = JSON.parse(fs.readFileSync(recorded, 'utf8')) as { suite: string, skill: string, passed: number, attempts: number, points: number, error?: string }[]
  const saved = new Map(outcomes.map(outcome => [`${outcome.suite}/${outcome.skill}`, outcome]))
  const round = (n: number) => n.toFixed(1)

  /** A summary older than the scorer reads differently when replayed; this pins the summary the plan quotes. */
  it('quotes a run whose every cell matches the saved summary', () => {
    const rows = table()
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      for (const skill of ['none', 'skill'] as const) {
        const [perfect, points] = row[skill] as [number, number]
        const outcome = saved.get(`${row.suite}/${skill}`)
        expect(outcome, `${row.suite} ${skill} is in the saved run`).toBeDefined()
        expect(outcome!.attempts, `${row.suite} ${skill} attempts`).toBe(attempts)
        expect([round(outcome!.passed), round(outcome!.points)], `${row.suite} ${skill}`).toEqual([round(perfect), round(points)])
      }
    }
  })
})
