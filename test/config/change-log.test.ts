import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { asChangeOf, ConfigChangeLog, diffConfig, undoDiffs } from '#src/config/change-log'
import { JobStore } from '#src/config/jobs'
import { WorkspaceStore } from '#src/config/store'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})
function temp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-changes-'))
  dirs.push(dir)
  return dir
}

const web = { id: 'web', command: 'node', args: ['a.js'], env: { A: '1' }, port: 3000 }
const api = { id: 'api', command: 'node' }
const db = { id: 'db', command: 'pg' }

describe('diffConfig and undoDiffs', () => {
  it.each([
    ['a changed field', [web, api], [{ ...web, port: 3001 }, api], ['servers.web.port']],
    ['an added and a removed key', [web], [{ ...web, env: { B: '2' } }], ['servers.web.env.A', 'servers.web.env.B']],
    ['a list without ids as one value', [web], [{ ...web, args: ['b.js'] }], ['servers.web.args']],
    ['added entries', [web], [web, api, db], ['servers.api', 'servers.db']],
    ['entries removed from the middle', [web, api, db], [db], ['servers.web', 'servers.api']],
    ['a new order as one value', [web, api], [api, web], ['servers']],
    ['the first entry', [], [web], ['servers.web']],
  ])('finds %s, and takes it back exactly', (_name, before, after, paths) => {
    const diffs = diffConfig({ meta: { writtenBy: '1' }, servers: before }, { meta: { writtenBy: '2' }, servers: after })
    expect(diffs.map(diff => diff.path.join('.'))).toEqual(paths)
    expect(undoDiffs({ servers: after }, JSON.parse(JSON.stringify(diffs)))).toEqual({ next: { servers: before }, conflicts: [] })
  })

  it('keeps later changes to anything else, and names what changed again', () => {
    const diffs = diffConfig({ servers: [web] }, { servers: [{ ...web, port: 3001, args: ['b.js'] }] })
    const later = { servers: [{ ...web, port: 3002, args: ['b.js'], label: 'Web' }, api] }
    const { next, conflicts } = undoDiffs(later, diffs)
    expect(conflicts).toEqual([['servers', 'web', 'port']])
    expect(next).toEqual({ servers: [{ ...later.servers[0], args: ['a.js'] }, api] })
  })

  it('walks a settings group and a list set for the first time', () => {
    const route = { id: 'a', host: 'a.lan' }
    const diffs = diffConfig({}, { host: { keep: 3 }, proxy: { enabled: true, routes: [route] } })
    expect(diffs.map(diff => diff.path.join('.'))).toEqual(['host.keep', 'proxy.enabled', 'proxy.routes.a'])
    const later = { host: { keep: 3, dir: 'x' }, proxy: { enabled: true, routes: [route, { id: 'b' }] } }
    expect(undoDiffs(later, diffs)).toEqual({ next: { host: { dir: 'x' }, proxy: { routes: [{ id: 'b' }] } }, conflicts: [] })
  })

  it('takes a stored null for a value, not for something missing', () => {
    const quiet = { id: 'web', command: 'node', port: null, label: null }
    const diffs = diffConfig({ servers: [quiet] }, { servers: [{ ...quiet, command: 'deno' }] })
    expect(diffs.map(diff => diff.path.join('.'))).toEqual(['servers.web.command'])
    expect(undoDiffs({ servers: [{ ...quiet, command: 'deno' }] }, diffs).next).toEqual({ servers: [quiet] })
  })

  it('refuses to put a field back into an entry that is gone', () => {
    const diffs = diffConfig({ servers: [web] }, { servers: [{ ...web, port: 3001 }] })
    expect(undoDiffs({ servers: [] }, diffs).conflicts).toEqual([['servers', 'web', 'port']])
  })
})

describe('what the stores record', () => {
  function stores() {
    const dir = temp()
    const store = new WorkspaceStore('default', path.join(dir, 'settings.json'), path.join(dir, 'servers.config.json'))
    store.load()
    return { dir, store, log: store.changeLog }
  }

  it('records a save with who asked, and nothing for one that changes nothing', () => {
    const { store, log } = stores()
    asChangeOf({ actor: 'agent', via: 'api', account: 'agents' }, () => store.addServer(web), 'earlier')
    store.updateServer('web', { port: 3000 })
    expect(log.all()).toMatchObject([{ file: 'servers', actor: 'agent', via: 'api', account: 'agents', undoes: 'earlier', diffs: [{ path: ['servers', 'web'], after: web }] }])
    if (process.platform !== 'win32')
      expect(fs.statSync(log.path).mode & 0o777).toBe(0o600)
  })

  it('records a hand edit as one, but not the first load', () => {
    const { store, log } = stores()
    const text = JSON.parse(fs.readFileSync(store.path, 'utf8')) as Record<string, unknown>
    fs.writeFileSync(store.path, JSON.stringify({ ...text, servers: [web] }))
    store.reloadFromDisk()
    expect(log.all()).toMatchObject([{ actor: 'user', via: 'file', diffs: [{ path: ['servers', 'web'] }] }])
    new WorkspaceStore('default', store.settingsPath, store.path).load()
    expect(log.all()).toHaveLength(1)
  })

  it('credits a hand edit to no one\'s request, and records what the CLI wrote once', () => {
    const { store, log } = stores()
    const edit = (servers: unknown[]): void => fs.writeFileSync(store.path, JSON.stringify({ ...JSON.parse(fs.readFileSync(store.path, 'utf8')) as object, servers }))
    const jobs = new JobStore(path.join(path.dirname(store.path), 'jobs.config.json'))
    jobs.read()
    fs.writeFileSync(jobs.path, JSON.stringify({ jobs: [{ id: 'mine', command: 'node' }] }))
    asChangeOf({ actor: 'agent', via: 'api', account: 'bob' }, () => jobs.add({ id: 'bobs', command: 'node' } as never))
    expect(log.all()).toMatchObject([{ via: 'file', diffs: [{ path: ['jobs', 'mine'] }] }, { account: 'bob', diffs: [{ path: ['jobs', 'bobs'] }] }])

    const cli = new WorkspaceStore('default', store.settingsPath, store.path)
    cli.load()
    asChangeOf({ actor: 'user', via: 'cli' }, () => cli.addServer(web))
    store.reloadFromDisk()
    expect(log.all().slice(2)).toMatchObject([{ via: 'cli', diffs: [{ path: ['servers', 'web'] }] }])
    edit([])
    store.reloadFromDisk()
    edit([web])
    store.reloadFromDisk()
    expect(log.all().slice(3)).toHaveLength(2)
    // The same edit again, after one the panel was not running to see.
    log.record('servers', { servers: [] }, { servers: [web] }, { edited: true })
    expect(log.all().slice(3)).toHaveLength(3)
  })

  it('does not take a jobs file that cannot be read for one with no jobs', () => {
    const file = path.join(temp(), 'jobs.config.json')
    const jobs = new JobStore(file)
    jobs.read()
    jobs.add({ id: 'nightly', command: 'node', args: [] } as never)
    const good = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, '{ broken')
    jobs.refresh()
    fs.writeFileSync(file, `${good} `)
    jobs.refresh()
    expect(jobs.changeLog.all().map(record => record.diffs.map(diff => diff.path.join('.')))).toEqual([['jobs.nightly']])
  })

  it('keeps a bounded number, the newest', () => {
    const log = new ConfigChangeLog(path.join(temp(), '.logs', 'x.ndjson'))
    for (let port = 1; port <= 260; port++)
      log.record('servers', { port: port - 1 }, { port })
    const kept = log.all()
    expect(kept).toHaveLength(200)
    expect(kept.at(-1)!.diffs[0]!.after).toBe(260)
  })

  it('loses only the line a crash tore', () => {
    const log = new ConfigChangeLog(path.join(temp(), '.logs', 'x.ndjson'))
    log.record('servers', { port: 1 }, { port: 2 })
    fs.appendFileSync(log.path, '{"id":"torn"')
    log.record('servers', { port: 2 }, { port: 3 })
    expect(log.all().map(record => record.diffs[0]!.after)).toEqual([2, 3])
  })
})
