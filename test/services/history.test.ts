import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { HistoryStore, readableHistory } from '#src/services/history'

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

describe('job runs from before 0.20', () => {
  it('are dropped on load: a job keeps its own run history, and is not a server', async () => {
    const { history, file } = await makeHistory()
    fs.writeFileSync(file, JSON.stringify({ events: [
      { serverId: 'nightly', ts: 1, type: 'job-run', detail: 'run finished', outcome: 'ok' },
      { serverId: 'nightly', ts: 2, type: 'start', detail: 'started' },
    ] }))
    expect(history.all().map(event => event.type)).toEqual(['start'])
  })
})

describe('a history file from before version 2', () => {
  const old = (version?: number) => ({
    ...(version === undefined ? {} : { version }),
    events: [
      { serverId: 'web', ts: 1, type: 'start', detail: 'node server.js --token sk-old', actor: 'user' },
      { serverId: 'web', ts: 2, type: 'crash', detail: 'code 1', runtimeMs: 5 },
    ],
  })

  it('loses every start detail in memory and on disk as soon as it is read', async () => {
    const { history, file } = await makeHistory()
    fs.writeFileSync(file, JSON.stringify(old(1)), { mode: 0o644 })

    expect(history.all()).toEqual([
      { serverId: 'web', ts: 1, type: 'start', detail: '', actor: 'user' },
      { serverId: 'web', ts: 2, type: 'crash', detail: 'code 1', runtimeMs: 5 },
    ])
    const disk = fs.readFileSync(file, 'utf8')
    expect(disk, 'no event was recorded, and the file is clean already').not.toContain('sk-old')
    expect(JSON.parse(disk).version).toBe(2)
    if (process.platform !== 'win32')
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })

  it('is stripped for any version but 2, and a version 2 file is left as it is', () => {
    for (const version of [undefined, 1, 3])
      expect(readableHistory(old(version))).toMatchObject({ stale: true, events: [{ detail: '' }, { detail: 'code 1' }] })
    expect(readableHistory(old(2))).toEqual({ stale: false, events: old(2).events })
  })

  it('reads as empty when it is no history document', () => {
    for (const document of [null, [], 'x', { version: 1 }, { version: 1, events: {} }])
      expect(readableHistory(document)).toEqual({ events: [], stale: false })
    expect(readableHistory({ version: 2, events: [null, 'x'] }).events).toEqual([])
  })
})
