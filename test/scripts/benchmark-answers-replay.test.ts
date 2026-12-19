import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The hand-written cases in `benchmark-answers.test.ts` are written by the same person who writes the
 * screen, so they cannot show recall: a rule can be tightened until every one passes and every real
 * answer is rejected. This replays a sweep of what models actually wrote.
 *
 * The stored `answer_matches_the_panel` flag is NOT ground truth. It was written by whichever screen
 * was current during that sweep, and an independent read of all 54 answers found every one correct
 * while the flag called four wrong. The bar is therefore 54/54 accepted.
 *
 * The screen is a deliberately simple fact-word matcher, not a parser: it cannot tell "not everything
 * is healthy: the gateway crashed" from "everything is healthy". Precision is checked against the
 * fixed cases in `benchmark-answers.test.ts`; this file exists to stop the screen losing recall.
 */

const screenPath = '../../docs/demo/benchmark/answers.mjs'
const { answerMatches } = await import(screenPath)

const shippedRun = path.join(import.meta.dirname, '../../docs/demo/benchmark/out/inventory-20261219/run-uwvmci')

function recorded() {
  if (!fs.existsSync(shippedRun))
    return []
  const answers = []
  for (const file of fs.readdirSync(shippedRun)) {
    if (!file.endsWith('.json'))
      continue
    const { results } = JSON.parse(fs.readFileSync(path.join(shippedRun, file), 'utf8'))
    for (const entry of results)
      answers.push({ arm: file.replace('.json', ''), task: entry.task, answer: entry.answer ?? '' })
  }
  return answers
}

const sweep = recorded()

describe.skipIf(sweep.length === 0)('benchmark answer screen against a recorded sweep', () => {
  it('accepts every answer a sweep recorded, because an independent read found them all correct', () => {
    const rejected = sweep.filter(entry => !answerMatches(entry.task, entry.answer)).map(entry => `${entry.arm} ${entry.task}`)
    expect(rejected).toEqual([])
  })

  it('is a pure function of its inputs, so a replay is reproducible', () => {
    for (const entry of sweep.slice(0, 5))
      expect(answerMatches(entry.task, entry.answer)).toBe(answerMatches(entry.task, entry.answer))
  })
})
