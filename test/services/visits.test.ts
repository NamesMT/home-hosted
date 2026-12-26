import type { ProxyRoute, ServerView } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Visits, visitsFile } from '#src/services/visits'

const MINUTE = 60_000
let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-visits-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function setup(overrides: { status?: string, onDemand?: object | null, enabled?: boolean, others?: object[], routes?: object[], deploy?: object } = {}) {
  const view = {
    id: 'wiki',
    status: overrides.status ?? 'running',
    deploy: overrides.deploy,
    config: { enabled: overrides.enabled ?? true, port: 4100, dependsOn: [], onDemand: overrides.onDemand === undefined ? { idleMinutes: 10 } : overrides.onDemand },
  }
  const start = vi.fn(async () => ({ ok: true }))
  const stop = vi.fn(async () => ({ ok: true }))
  const applyRoutes = vi.fn()
  const inProgress = vi.fn(async (): Promise<Map<string, number> | null> => new Map())
  const visits = new Visits({
    workspaces: () => [{ id: 'default', supervisor: { views: () => [view, ...(overrides.others ?? [])] as unknown as ServerView[], start: start as never, stop: stop as never } }],
    routes: () => (overrides.routes ?? [{ enabled: true, target: 'server', workspace: 'default', server: 'wiki', host: 'wiki.lan' }]) as ProxyRoute[],
    inProgress,
    applyRoutes,
    dir,
  })
  const visit = () => fs.appendFileSync(visitsFile(dir, 'wiki.lan'), '{"status":200}\n')
  return { view, start, stop, applyRoutes, inProgress, visits, visit }
}

describe('a server started by its visitors', () => {
  it('is started once however many wait, and left alone for a while after it failed', () => {
    const { visits, start, view } = setup({ status: 'stopped' })
    expect(visits.wake('default', 'wiki', 0)).toBe('starting')
    expect(visits.wake('default', 'wiki', 1000)).toBe('starting')
    expect(start).toHaveBeenCalledExactlyOnceWith('wiki', { actor: 'policy' })
    view.status = 'crashed'
    expect(visits.wake('default', 'wiki', 2000)).toBe('failed')
    expect(visits.wake('default', 'wiki', 31_000)).toBe('starting')
    expect(start).toHaveBeenCalledTimes(2)
  })

  it('is tried again after its port was taken, and waits for a deploy', () => {
    const { visits, start, view } = setup({ status: 'conflict' })
    expect(visits.wake('default', 'wiki', 0)).toBe('starting')
    expect(visits.wake('default', 'wiki', 1000)).toBe('failed')
    visits.wake('default', 'wiki', 31_000)
    expect(start).toHaveBeenCalledTimes(2)
    view.deploy = { running: true }
    visits.wake('default', 'wiki', 62_000)
    expect(start).toHaveBeenCalledTimes(2)
  })

  it('brings the engine in line when it still sends visitors of a running server here', () => {
    const { visits, start, applyRoutes } = setup()
    visits.wake('default', 'wiki', 0)
    visits.wake('default', 'wiki', 1000)
    expect(applyRoutes).toHaveBeenCalledOnce()
    expect(start).not.toHaveBeenCalled()
  })

  it('is left to its owner once the panel gave up on it', () => {
    const { visits, start, view } = setup({ status: 'stopped' })
    Object.assign(view, { stoppedByPanel: true })
    expect(visits.wake('default', 'wiki')).toBe('failed')
    expect(start).not.toHaveBeenCalled()
  })

  it.each([{ onDemand: null }, { enabled: false }])('is not started with %o', (overrides) => {
    const { visits, start } = setup({ status: 'stopped', ...overrides })
    expect(visits.wake('default', 'wiki')).toBe('unknown')
    expect(visits.wake('default', 'gone')).toBe('unknown')
    expect(start).not.toHaveBeenCalled()
  })

  it('stops after its idle time, counted from the last visit', async () => {
    const { visits, stop, visit } = setup()
    await visits.tick(MINUTE)
    visit()
    await visits.tick(10 * MINUTE)
    await visits.tick(19 * MINUTE)
    expect(stop).not.toHaveBeenCalled()
    await visits.tick(20 * MINUTE)
    expect(stop).toHaveBeenCalledExactlyOnceWith('wiki', { actor: 'policy' })
  })

  it('counts the visits of a hostname however the route spells it', async () => {
    const { visits, stop, visit } = setup({ routes: [{ enabled: true, target: 'server', workspace: 'default', server: 'wiki', host: 'Wiki.LAN' }] })
    await visits.tick(MINUTE)
    visit()
    await visits.tick(12 * MINUTE)
    expect(stop).not.toHaveBeenCalled()
  })

  it('keeps running while a connection is open or the engine does not say', async () => {
    const { visits, stop, inProgress } = setup()
    await visits.tick(MINUTE)
    inProgress.mockResolvedValueOnce(new Map([['127.0.0.1:4100', 1]]))
    await visits.tick(12 * MINUTE)
    inProgress.mockResolvedValueOnce(null)
    await visits.tick(23 * MINUTE)
    expect(stop).not.toHaveBeenCalled()
    inProgress.mockResolvedValueOnce(new Map([['127.0.0.1:4100', 0], ['127.0.0.1:9', 3]]))
    await visits.tick(34 * MINUTE)
    expect(stop).toHaveBeenCalledOnce()
  })

  it.each([
    ['its idle time is 0', { onDemand: { idleMinutes: 0 } }],
    ['no route leads to it', { routes: [] }],
    ['it is being deployed', { deploy: { running: true } }],
    ['a running server needs it', { others: [{ id: 'web', status: 'running', config: { enabled: true, port: 1, dependsOn: ['wiki'] } }] }],
  ])('is never stopped while %s', async (_, overrides) => {
    const { visits, stop } = setup(overrides)
    await visits.tick(MINUTE)
    await visits.tick(100 * MINUTE)
    expect(stop).not.toHaveBeenCalled()
  })
})
