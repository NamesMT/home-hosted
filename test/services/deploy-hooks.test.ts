import { describe, expect, it, vi } from 'vitest'
import { DeployHooks } from '#src/services/deploy-hooks'

/** A supervisor whose deploys end when the test says so. */
function fakeRuntime() {
  let finish = (): void => {}
  const state = { deploying: false, known: true, started: 0 }
  const supervisor = {
    isDeploying: () => state.deploying,
    deploy: vi.fn(async () => {
      state.started += 1
      state.deploying = true
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      state.deploying = false
      return { ok: true }
    }),
  }
  const runtime = { id: 'default', supervisor, store: { getServer: () => state.known ? {} : null } } as never
  return { runtime, supervisor, state, finish: () => finish() }
}

describe('push webhooks and deploys', () => {
  it('runs one more after the running one, however many pushes arrive meanwhile', async () => {
    const { runtime, supervisor, state, finish } = fakeRuntime()
    const hooks = new DeployHooks(1)
    expect(hooks.ask(runtime, 'web')).toEqual({ queued: false })
    for (let i = 0; i < 3; i++)
      expect(hooks.ask(runtime, 'web')).toEqual({ queued: true })
    finish()
    await vi.waitFor(() => expect(state.started).toBe(2))
    finish()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(state.started, 'three pushes, one deploy more').toBe(2)
    expect(hooks.ask(runtime, 'web')).toEqual({ queued: false })
    expect(supervisor.deploy).toHaveBeenLastCalledWith('web', { actor: 'agent', via: 'hook' })
    finish()
  })

  it('waits for a deploy started by hand, and gives up when the server is gone', async () => {
    const { runtime, state, finish } = fakeRuntime()
    const hooks = new DeployHooks(1)
    state.deploying = true
    expect(hooks.ask(runtime, 'web')).toEqual({ queued: true })
    await new Promise(resolve => setTimeout(resolve, 20))
    hooks.ask(runtime, 'web')
    expect(state.started).toBe(0)
    state.deploying = false
    await vi.waitFor(() => expect(state.started).toBe(1))
    finish()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(state.started, 'both pushes came before it began').toBe(1)
    hooks.ask(runtime, 'web')
    await vi.waitFor(() => expect(state.started).toBe(2))
    hooks.ask(runtime, 'web')
    state.known = false
    finish()
    await vi.waitFor(() => expect(state.deploying).toBe(false))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(state.started).toBe(2)
  })
})
