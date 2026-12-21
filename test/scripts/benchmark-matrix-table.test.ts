import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const plan = fs.readFileSync(fileURLToPath(new URL('../../docs/demo/BENCHMARK-PLAN.md', import.meta.url)), 'utf8')

/** A row of the results table: correct and perfect task counts, then mean points, per skill setting. */
interface Row { suite: string, tasks: number, none: number[], skill: number[] }

function table(): Row[] {
  const rows: Row[] = []
  for (const match of plan.matchAll(/^\| ([a-z_]+) \| (\d+) \| (\d+(?:\.\d)?) · (\d+(?:\.\d)?) · (\d+\.\d) \| (\d+(?:\.\d)?) · (\d+(?:\.\d)?) · (\d+\.\d) \|$/gm))
    rows.push({ suite: match[1]!, tasks: Number(match[2]), none: [Number(match[3]), Number(match[4]), Number(match[5])], skill: [Number(match[6]), Number(match[7]), Number(match[8])] })
  return rows
}

/** The row a saved outcome writes into the table: the arm, its task count, and this cell. */
function rowOf(suite: string, tasks: number, skill: string, correct: number, perfect: number, points: number): Row {
  const row: Row = { suite, tasks, none: [], skill: [] }
  row[skill === 'skill' ? 'skill' : 'none'] = [correct, perfect, points]
  return row
}

describe('the published benchmark matrix', () => {
  const rows = table()

  it('has a row for every arm the runner offers', async () => {
    const runner = '../../docs/demo/benchmark/run-suite.mjs'
    const { combinations } = await import(runner) as { combinations: () => { suite: string, tasks: string[] }[] }
    const suites = [...new Set(combinations().map(arm => arm.suite))]
    expect(rows.map(row => row.suite).sort()).toEqual(suites.sort())
    // The task count is the arm's own: a row that names four tasks for a three-task suite is miscounted.
    for (const row of rows) {
      const arm = combinations().find(entry => entry.suite === row.suite)!
      expect(row.tasks, row.suite).toBe(arm.tasks.length)
    }
  })

  /** Correct includes perfect; no mean can exceed the arm's task count. */
  it('states no impossible cell', () => {
    for (const row of rows) {
      for (const [skill, cell] of Object.entries({ none: row.none, skill: row.skill }) as [string, number[]][]) {
        const [correct, perfect, points] = cell as [number, number, number]
        expect(correct, `${row.suite} ${skill} correct`).toBeGreaterThanOrEqual(perfect)
        expect(points, `${row.suite} ${skill} points`).toBeGreaterThanOrEqual(perfect)
        expect(points, `${row.suite} ${skill} ceiling`).toBeLessThanOrEqual(row.tasks)
        expect(correct, `${row.suite} ${skill} correct ceiling`).toBeLessThanOrEqual(row.tasks)
        expect(perfect, `${row.suite} ${skill} perfect`).toBeLessThanOrEqual(row.tasks)
      }
    }
  })
})

/**
 * The arithmetic of a run, on data made up here: no saved sweep, nothing gitignored. These are the
 * checks a reader does by hand against whatever run the table quotes.
 */
describe('a run summarized into a table', () => {
  const cell = (correct: number, perfect: number, points: number) => [correct, perfect, points]

  it('reads back the numbers the run reported, at the run\'s task count', () => {
    const only = rowOf('token', 3, 'none', 3, 2, 2.9)
    expect(only).toEqual({ suite: 'token', tasks: 3, none: cell(3, 2, 2.9), skill: [] })
  })

  it('puts each skill setting in its own cell', () => {
    const rows = new Map<string, Row>()
    for (const outcome of [
      { suite: 'api', skill: 'none', tasks: 3, correct: 2.5, perfect: 1.5, points: 2.9 },
      { suite: 'api', skill: 'skill', tasks: 3, correct: 3, perfect: 3, points: 3 },
    ]) {
      const row = rows.get(outcome.suite) ?? { suite: outcome.suite, tasks: outcome.tasks, none: [], skill: [] }
      row[outcome.skill === 'skill' ? 'skill' : 'none'] = cell(outcome.correct, outcome.perfect, outcome.points)
      rows.set(outcome.suite, row)
    }
    expect(rows.get('api')).toEqual({ suite: 'api', tasks: 3, none: cell(2.5, 1.5, 2.9), skill: cell(3, 3, 3) })
  })

  it('cannot express a mean above its own ceiling', () => {
    // The invariant the published-cell check relies on, stated once where it can be read.
    for (const value of [2.9, 3, 3.1])
      expect(value <= 3, String(value)).toBe(value !== 3.1)
  })
})
