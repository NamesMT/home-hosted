import { expect, it } from 'vitest'

const runner = '../../docs/demo/benchmark/run-suite.mjs'
const recordModule = '../../docs/demo/benchmark/record.mjs'
const { TASKS } = await import(runner)
const { RECORD_FIELDS, recordHint } = await import(recordModule)

/**
 * The hint is what makes the record possible. A task that is graded from a record but never asks for
 * one would fail every run for the wrong reason.
 */
it('every record-graded task asks for exactly the keys it is graded on', () => {
  for (const task of Object.keys(RECORD_FIELDS)) {
    expect(TASKS[task], `the plan has ${task}`).toBeDefined()
    const hint = recordHint(task)
    expect(hint, `${task} is asked for a record`).toContain('```json')
    for (const field of RECORD_FIELDS[task])
      expect(hint, `${task} names ${field}`).toContain(`"${field}"`)
  }
})

it('never asks an action task for a record', () => {
  for (const task of ['install', 'restart', 'stop', 'fix', 'cliBoundary'])
    expect(recordHint(task), task).toBe('')
})
