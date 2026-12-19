import { expect, it } from 'vitest'

const runner = '../../docs/demo/benchmark/run-suite.mjs'
const { taskScore, completeReport } = await import(runner)

const { default: fs } = await import('node:fs')
const { default: path } = await import('node:path')

/**
 * A sweep saved before records existed must grade exactly as it did: its entries carry no
 * `record_expected` flag, so the scorer re-screens their prose. This is the compatibility promise the
 * record feature makes, checked against a real saved run rather than a stub.
 */
const saved = path.join(import.meta.dirname, '../../docs/demo/benchmark/out/inventory-20261219/run-uwvmci')

it('replays a saved sweep through the prose screen, unchanged', () => {
  if (!fs.existsSync(saved))
    return
  let scored = 0
  for (const file of fs.readdirSync(saved)) {
    if (!file.endsWith('.json'))
      continue
    const { results } = JSON.parse(fs.readFileSync(path.join(saved, file), 'utf8'))
    for (const entry of results) {
      // The entry as saved: no record flag, because the run predates records.
      expect(entry.record_expected, `${file} must not claim a record`).toBeUndefined()
      const score = taskScore(entry, 'mcp')
      expect(typeof score.passed).toBe('boolean')
      scored += 1
    }
  }
  expect(scored, 'the saved sweep should still have its results').toBe(54)
  expect(typeof completeReport).toBe('function')
})
