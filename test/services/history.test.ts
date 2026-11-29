import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HistoryStore } from '#src/services/history'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function makeHistory() {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-history-'))
  dirs.push(dir)
  const file = path.join(dir, 'history.json')
  return { history: new HistoryStore(file), file }
}

const HOUR = 60 * 60 * 1000

describe('history store', () => {
  it('counts restarts, crashes and forced restarts inside the window', async () => {
    const { history } = await makeHistory()
    const now = Date.now()

    history.record('web', { type: 'start', detail: 'run' }, now - 3 * HOUR)
    history.record('web', { type: 'exit', detail: 'code 0', runtimeMs: 1 * HOUR }, now - 2 * HOUR)
    history.record('web', { type: 'start', detail: 'run' }, now - 2 * HOUR)
    history.record('web', { type: 'unhealthy', detail: 'port silent' }, now - 90 * 60 * 1000)
    history.record('web', { type: 'forced-restart', detail: 'port stayed unhealthy' }, now - 90 * 60 * 1000)
    history.record('web', { type: 'crash', detail: 'gave up', runtimeMs: 30 * 60 * 1000 }, now - 30 * 60 * 1000)

    const summary = history.summarize('web', 24 * HOUR, now)
    expect(summary.restarts).toBe(2)
    expect(summary.crashes).toBe(1)
    expect(summary.forcedRestarts).toBe(1)
    expect(summary.lastCrashAt).toBe(now - 30 * 60 * 1000)
    expect(summary.lastRuntimeMs).toBe(30 * 60 * 1000)
    expect(summary.events.length).toBe(6)
  })

  it('ignores events from other servers and outside the window', async () => {
    const { history } = await makeHistory()
    const now = Date.now()

    history.record('web', { type: 'start', detail: 'run' }, now - 100 * HOUR)
    history.record('web', { type: 'crash', detail: 'old', runtimeMs: 1000 }, now - 100 * HOUR)
    history.record('api', { type: 'crash', detail: 'other server', runtimeMs: 1000 }, now)

    const summary = history.summarize('web', 24 * HOUR, now)
    expect(summary.crashes).toBe(0)
    expect(summary.restarts).toBe(0)
    expect(summary.lastCrashAt).toBe(now - 100 * HOUR)
  })

  it('returns only the events inside the window it summarizes', async () => {
    const { history } = await makeHistory()
    const now = Date.now()

    history.record('web', { type: 'start', detail: 'run' }, now - 100 * HOUR)
    history.record('web', { type: 'crash', detail: 'old', runtimeMs: 1000 }, now - 99 * HOUR)
    history.record('web', { type: 'start', detail: 'run' }, now - 2 * HOUR)
    history.record('web', { type: 'crash', detail: 'recent', runtimeMs: 1000 }, now - 1 * HOUR)

    const summary = history.summarize('web', 24 * HOUR, now)
    expect(summary.crashes).toBe(1)
    expect(summary.events.map(event => event.detail)).toEqual(['run', 'recent'])
    for (const event of summary.events)
      expect(event.ts, 'every event belongs to the window').toBeGreaterThanOrEqual(now - 24 * HOUR)

    expect(history.all().length).toBe(4)
    expect(history.summarize('web', 365 * 24 * HOUR, now).events.length).toBe(4)
  })

  it('derives uptime from recorded runtimes plus the in-flight interval', async () => {
    const { history } = await makeHistory()
    const now = Date.now()

    history.record('web', { type: 'start', detail: 'run' }, now - 20 * HOUR)
    history.record('web', { type: 'exit', detail: 'code 0', runtimeMs: 6 * HOUR }, now - 14 * HOUR)
    history.record('web', { type: 'start', detail: 'run' }, now - 2 * HOUR)

    const summary = history.summarize('web', 24 * HOUR, now, now - 2 * HOUR)
    expect(summary.uptimeRatio).toBeCloseTo(8 / 20, 2)
  })

  it('reports a new server that has been up all along as fully up', async () => {
    const { history } = await makeHistory()
    const now = Date.now()
    history.record('web', { type: 'start', detail: 'run' }, now - 10 * 60_000)
    expect(history.summarize('web', 24 * HOUR, now, now - 10 * 60_000).uptimeRatio).toBeCloseTo(1, 2)
  })

  it('reports uptime as unknown before anything is recorded', async () => {
    const { history } = await makeHistory()
    expect(history.summarize('web', 24 * HOUR).uptimeRatio).toBeNull()
  })

  it('counts only the part of a run that falls inside the window', async () => {
    const { history } = await makeHistory()
    const now = Date.now()

    history.record('web', { type: 'exit', detail: 'code 0', runtimeMs: 24 * HOUR }, now - 12 * HOUR)
    expect(history.summarize('web', 24 * HOUR, now).uptimeRatio).toBeCloseTo(0.5, 2)
  })

  it('does not exceed 100 percent when a run is longer than the window', async () => {
    const { history } = await makeHistory()
    const now = Date.now()
    history.record('web', { type: 'exit', detail: 'code 0', runtimeMs: 40 * HOUR }, now - HOUR)
    history.record('web', { type: 'start', detail: 'run' }, now - HOUR)
    expect(history.summarize('web', 24 * HOUR, now, now - HOUR).uptimeRatio).toBe(1)
  })

  it('persists across instances and flushes on dispose', async () => {
    const { history, file } = await makeHistory()
    history.record('web', { type: 'crash', detail: 'boom', runtimeMs: 1000 })
    history.dispose()

    expect(fs.existsSync(file)).toBe(true)
    const reloaded = new HistoryStore(file)
    expect(reloaded.summarize('web', 24 * HOUR).crashes).toBe(1)
  })

  it('never writes over the file on dispose when it was never read', async () => {
    const { history: first, file } = await makeHistory()
    first.record('web', { type: 'crash', detail: 'boom', runtimeMs: 1000 })
    first.dispose()
    const before = fs.readFileSync(file, 'utf8')

    new HistoryStore(file).dispose()
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
  })

  it('survives a corrupt file', async () => {
    const { history, file } = await makeHistory()
    await fs.promises.writeFile(file, '{ not json')

    const fresh = new HistoryStore(file)
    expect(fresh.summarize('web', 24 * HOUR).crashes).toBe(0)
    expect(history.all()).toEqual([])
  })
})

describe('forget', () => {
  it('drops only that server, and stops showing its crash as the last one', async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-forget-'))
    try {
      const file = path.join(dir, 'history.json')
      const store = new HistoryStore(file)
      store.record('gone', { type: 'crash', detail: 'the removed server' })
      store.record('kept', { type: 'crash', detail: 'still here' })
      expect(store.summarize('gone', 86_400_000).lastCrashAt).not.toBeNull()

      store.forget('gone')

      expect(store.summarize('gone', 86_400_000).lastCrashAt, 'no crash to report').toBeNull()
      expect(store.summarize('gone', 86_400_000).events).toEqual([])
      expect(store.summarize('kept', 86_400_000).lastCrashAt).not.toBeNull()

      store.dispose()
      expect(new HistoryStore(file).summarize('gone', 86_400_000).lastCrashAt).toBeNull()
      store.dispose()
    }
    finally {
      await fs.promises.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('pinning the newest job-run', () => {
  it('keeps one per server even when the window rolls far past it', async () => {
    const { history } = await makeHistory()
    history.record('quiet', { type: 'job-run', detail: 'run started', outcome: 'running' }, 1)
    // Enough noise to roll the 5000-event window past the pin; fewer events pass with the pin removed.
    for (let index = 0; index < 5200; index += 1)
      history.record('chatty', { type: 'start', detail: `start ${index}` }, 1000 + index)

    const kept = history.all().filter(event => event.serverId === 'quiet' && event.type === 'job-run')
    expect(kept, 'the catch-up input must not be evicted').toHaveLength(1)
    expect(kept[0]!.outcome).toBe('running')
    expect(history.all().length).toBeLessThanOrEqual(5000)
  })
})

describe('bounded pinning', () => {
  it('keeps the total within the ceiling even with more ids than pins', async () => {
    const { history } = await makeHistory()
    for (let id = 0; id < 260; id += 1)
      history.record(`s${id}`, { type: 'job-run', detail: 'run started', outcome: 'running' }, 1 + id)
    for (let index = 0; index < 5200; index += 1)
      history.record('chatty', { type: 'start', detail: `start ${index}` }, 10_000 + index)

    const kept = history.all()
    expect(kept.length).toBeLessThanOrEqual(5_200)
    expect(kept.some(event => event.serverId === 's259' && event.type === 'job-run')).toBe(true)
    expect(kept.some(event => event.serverId === 's0' && event.type === 'job-run')).toBe(false)
  })
})
