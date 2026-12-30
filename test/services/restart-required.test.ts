import process from 'node:process'
import { aroundEach, describe, expect, it } from 'vitest'
import { makeSupervisor, view, waitForStatus, withSupervisorScope } from '../support/supervisor-harness'

aroundEach(withSupervisorScope)

/** restartRequired is absent when false (an optional response field, like `adopted`). */
function requiresRestart(supervisor: Parameters<typeof view>[0], id = 'web'): boolean {
  return view(supervisor, id).restartRequired ?? false
}

describe('restartRequired', () => {
  const base = (): Record<string, unknown> => ({
    id: 'web',
    command: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    port: null,
    restart: { enabled: false },
    health: { enabled: false },
  })

  it.each([[false, 'dispose'], [true, 'dispose'], [false, 'stopAll'], [true, 'stopAll']] as const)('stops a run when persistence changes from %s via %s', async (persistent, action) => {
    const { supervisor, store } = await makeSupervisor([{ ...base(), persistent }])
    try {
      await supervisor.start('web')
      await waitForStatus(supervisor, 'web', 'running')
      expect(view(supervisor, 'web').panelStopAction).toBe(persistent ? 'leave-running' : 'stop')
      store.updateServer('web', { persistent: !persistent })
      expect(view(supervisor, 'web').panelStopAction).toBe('stop')
      const pid = view(supervisor, 'web').pid!
      await supervisor[action]()
      expect(() => process.kill(pid, 0)).toThrow()
      expect(view(supervisor, 'web').panelStopAction).toBeUndefined()
      expect(view(supervisor, 'web').status).toBe('stopped')
    }
    finally {
      await supervisor.stopAll({ withPersistent: true })
    }
  })

  it('is false while the running config is the current one', async () => {
    const harness = await makeSupervisor([base()])
    await harness.supervisor.start('web')
    await waitForStatus(harness.supervisor, 'web', 'running')

    expect(requiresRestart(harness.supervisor)).toBe(false)
  })

  it('is true once a field that needs a restart changes', async () => {
    const harness = await makeSupervisor([base()])
    await harness.supervisor.start('web')
    await waitForStatus(harness.supervisor, 'web', 'running')

    // The store's own change event is what runs `sync()`, so this is the real path a save takes.
    harness.store.updateServer('web', { args: ['-e', 'setInterval(() => {}, 2000)'] })

    expect(requiresRestart(harness.supervisor), 'the running process still has the old args').toBe(true)
  })

  it('reports only pending field names across edits and reversions', async () => {
    const { supervisor, store } = await makeSupervisor([{ ...base(), env: { A: 'old', B: 'old' } }])
    await supervisor.start('web')
    await waitForStatus(supervisor, 'web', 'running')
    store.updateServer('web', { env: { B: 'two', A: 'one' }, label: 'live' })
    store.updateServer('web', { persistent: true })
    expect(view(supervisor, 'web').restartFields).toEqual(['env', 'persistent'])
    store.updateServer('web', { persistent: false })
    expect(view(supervisor, 'web').restartFields).toEqual(['env'])
    store.updateServer('web', { env: { B: 'old', A: 'old' } })
    expect(view(supervisor, 'web').restartFields).toBeUndefined()
  })

  it('is false again after the restart it asked for', async () => {
    const harness = await makeSupervisor([base()])
    await harness.supervisor.start('web')
    await waitForStatus(harness.supervisor, 'web', 'running')

    harness.store.updateServer('web', { args: ['-e', 'setInterval(() => {}, 2000)'] })
    expect(requiresRestart(harness.supervisor)).toBe(true)

    await harness.supervisor.restart('web')
    await waitForStatus(harness.supervisor, 'web', 'running')
    expect(requiresRestart(harness.supervisor)).toBe(false)
  })

  it('ignores a change that does not need a restart', async () => {
    const harness = await makeSupervisor([base()])
    await harness.supervisor.start('web')
    await waitForStatus(harness.supervisor, 'web', 'running')

    harness.store.updateServer('web', { label: 'my web app' })

    expect(requiresRestart(harness.supervisor)).toBe(false)
  })

  it('is false for an entry that is not running', async () => {
    const harness = await makeSupervisor([base()])
    expect(requiresRestart(harness.supervisor)).toBe(false)
  })
})
