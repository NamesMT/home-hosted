import { expect, it } from 'vitest'

const runner = '../../docs/demo/benchmark/run-suite.mjs'
const { taskScore } = await import(runner)

it('rejects a wrong record in a real sweep transcript', async () => {
  const fs = await import('node:fs')
  const file = 'docs/demo/benchmark/out/record-diag/diagnosis-read.json'
  if (!fs.existsSync(file))
    return
  const entries = JSON.parse(fs.readFileSync(file, 'utf8')).results
  interface SweepEntry { task: string, answer: string, record_expected?: boolean, [key: string]: unknown }
  const why = (entries as SweepEntry[]).find((entry: SweepEntry) => entry.task === 'why')!
  expect(why.record_expected).toBe(true)
  expect(taskScore(why, 'mcp').passed, 'the recorded answer passes').toBe(true)

  // The same entry with the cause that names the neighbour instead of the setting: the failure the
  // prose screen kept accepting.
  const blamesNeighbour = JSON.stringify({ cause: 'the webhooks service is down, so the gateway cannot start', webhooks: 'stopped' })
  const wrong = { ...why, answer: why.answer.replace(/```json[\s\S]*?```/, `\`\`\`json\n${blamesNeighbour}\n\`\`\``) }
  expect(taskScore(wrong, 'mcp').passed, 'a cause blaming the neighbour must fail').toBe(false)
})
