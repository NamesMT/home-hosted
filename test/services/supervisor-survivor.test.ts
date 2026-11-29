import { spawn } from 'node:child_process'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanups, freePort, httpServerConfig, isAlive, makeSupervisor, portAccepts, runCleanups, view, waitFor } from '../support/supervisor-harness'

/**
 * Liveness is the seam: `immortal` pids read as alive whatever happens, `recycled` as born after their run.
 * A pid that outlives SIGKILL cannot be made on purpose; everything else runs for real.
 */
const immortal = new Set<number>()
const recycled = new Set<number>()
vi.mock('#src/providers/port', async (importOriginal) => {
  const original = await importOriginal<typeof import('#src/providers/port')>()
  return {
    ...original,
    isProcessAlive: (pid: number) => immortal.has(pid) || original.isProcessAlive(pid),
    // A real SIGKILLed process is an unreaped zombie, which processLiveness calls 'gone'; the seam overrides that.
    processLiveness: async (...args: Parameters<typeof original.processLiveness>) => {
      if (recycled.has(args[0]))
        return 'recycled' as const
      if (immortal.has(args[0]))
        return 'live' as const
      return original.processLiveness(...args)
    },
  }
})

afterEach(async () => {
  immortal.clear()
  recycled.clear()
  await runCleanups()
})

async function adoptedEntry(): Promise<{ supervisor: Awaited<ReturnType<typeof makeSupervisor>>['supervisor'], successorPid: number, history: Awaited<ReturnType<typeof makeSupervisor>>['history'] }> {
  const port = await freePort()
  const harness = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'follow', stop: { graceMs: 200 } })])
  const successor = spawn(process.execPath, httpServerConfig(port).args as string[], {
    env: { ...process.env, PORT: String(port), HHOSTED_SERVER_ID: 'web' },
    stdio: 'ignore',
  })
  const successorPid = successor.pid!
  cleanups.push(() => {
    try {
      process.kill(successorPid, 'SIGKILL')
    }
    catch {
    }
  })
  while (!(await portAccepts(port)))
    await new Promise(resolve => setTimeout(resolve, 50))
  await harness.supervisor.start('web')
  expect(view(harness.supervisor, 'web').adopted, 'the fixture must be an adopted successor').toBe(true)
  return { supervisor: harness.supervisor, successorPid, history: harness.history }
}

describe('an adopted pid the OS recycled', () => {
  it('is never signalled by a stop', async () => {
    const { supervisor, successorPid } = await adoptedEntry()
    recycled.add(successorPid)

    const result = await supervisor.stop('web')
    expect(result.ok).toBe(true)
    expect(isAlive(successorPid), 'the stranger now holding the pid survives the stop').toBe(true)
    expect(supervisor.logLines('web').some(line => line.text.includes(`pid ${successorPid} belongs to another process now`))).toBe(true)
  })

  it('stops being watched once the tick reads its birth', async () => {
    const { supervisor, successorPid } = await adoptedEntry()
    recycled.add(successorPid)

    await waitFor(() => supervisor.logLines('web').some(line => line.text.includes(`pid ${successorPid} belongs to another process now`)), 10000)
    expect(isAlive(successorPid)).toBe(true)
  })
})

describe('a process that survives its stop', () => {
  it('is a conflict for a non-persistent entry too, never "stopped"', async () => {
    const { supervisor, successorPid } = await adoptedEntry()
    immortal.add(successorPid)

    const result = await supervisor.stop('web')
    expect(result.ok).toBe(false)
    expect(result.error).toContain(`pid ${successorPid} survived the stop`)
    expect(result.reason, 'callers decide from the code, not the text').toBe('survivor')
    expect(view(supervisor, 'web').status).toBe('conflict')
  })

  it('ends a restart with the stop\'s refusal, keeping the survivor\'s pid', async () => {
    const { supervisor, successorPid, history } = await adoptedEntry()
    immortal.add(successorPid)
    const starts = history.all().filter(event => event.type === 'start').length

    const result = await supervisor.restart('web')
    expect(result.ok).toBe(false)
    expect(result.error).toContain('survived the stop')
    const after = view(supervisor, 'web')
    expect(after.status).toBe('conflict')
    expect(after.pid, 'the survivor stays this entry\'s, so nothing starts beside it').toBe(successorPid)
    expect(history.all().filter(event => event.type === 'start').length, 'no second process was spawned').toBe(starts)
    expect(supervisor.logLines('web').filter(line => line.text.startsWith('adopted pid')), 'not adopted again').toHaveLength(1)
  })

  it('is not a survivor when the pid was recycled to another process', async () => {
    const { supervisor, successorPid } = await adoptedEntry()
    immortal.add(successorPid)
    recycled.add(successorPid)

    const result = await supervisor.stop('web')
    expect(result.ok, `a stranger holding a recycled pid is not this entry's survivor: ${result.error}`).toBe(true)
    const after = view(supervisor, 'web')
    expect(after.status).toBe('stopped')
    expect(after.pid, 'the recycled pid must not stay on this entry').toBeNull()
    expect(after.lastError).toBeNull()
  })
})
