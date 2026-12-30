import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { lsLines, otherWorkspacesLine, portLine, rowFromView } from '#src/cli/ls'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { home, runCli, routes, writeRuntime } = await cliPanelFixture()

const config = (port: number | null = null) => ({ port, command: 'node', args: ['a.js'] })
const web = { id: 'web', status: 'running', health: 'unhealthy', pid: 7, url: 'http://localhost:6901', lastError: null, restartRequired: true, config: config(6901), history: { events: [{ serverId: 'web', ts: 1, type: 'unhealthy', detail: 'answered 503' }] } }
const db = { id: 'db', status: 'crashed', health: 'unknown', pid: null, url: null, lastError: 'exited with code 1', config: config() }
const state = { body: { workspaces: [{ id: 'default', servers: [web] }, { id: 'media', servers: [db, { ...db, id: 'ok', status: 'running' }] }] } }
const servers = { body: { workspaceId: 'default', servers: [web] } }

/** With no run.json: `null` leaves a workspace declared but its file broken. */
function declare(workspaces: Record<string, string[] | null>): void {
  const root = path.join(home, '.hh')
  fs.writeFileSync(path.join(root, 'workspaces.json'), JSON.stringify({ workspaces: Object.keys(workspaces).map(id => ({ id, label: id })) }))
  for (const [id, ids] of Object.entries(workspaces)) {
    fs.mkdirSync(path.join(root, id), { recursive: true })
    fs.writeFileSync(path.join(root, id, 'servers.config.json'), ids === null ? '{ broken' : JSON.stringify({ meta: { schema: 2 }, servers: ids.map(entry => ({ id: entry, command: 'node' })) }))
  }
}

describe('ls with the panel up', () => {
  it('reports health, address, process and reason per row, and names the other workspaces', async () => {
    writeRuntime((await routes({ '/_hh/servers': servers, '/_hh/api/state': state })).url)
    const parsed = JSON.parse((await runCli(['ls', '--json'])).stdout)
    expect(parsed.servers).toEqual([expect.objectContaining({ workspaceId: 'default', id: 'web', status: 'running', health: 'unhealthy', url: 'http://localhost:6901', pid: 7, port: 6901, lastError: 'answered 503', restartRequired: true, attention: true })])
    expect(parsed.otherWorkspaces).toEqual([{ id: 'media', servers: 2, running: 1, needingAttention: 1 }])

    const text = await runCli(['ls'])
    expect(text.stdout).toMatch(/^web +unhealthy +6901 +node a\.js$/m)
    expect(text.stdout.trimEnd().split('\n').at(-1)).toMatch(/^other workspaces: media \(2 servers, 1 needs attention\) — `.* ls --all` lists them$/)
  })

  it('still lists when the other workspaces cannot be read', async () => {
    writeRuntime((await routes({ '/_hh/servers': servers })).url)
    const result = await runCli(['ls', '--json'])
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout).servers).toHaveLength(1)
    expect(JSON.parse(result.stdout)).not.toHaveProperty('otherWorkspaces')
  })

  it('lists every workspace with --all, and refuses it with -w', async () => {
    writeRuntime((await routes({ '/_hh/api/state': state })).url)
    const all = JSON.parse((await runCli(['ls', '--all', '--json'])).stdout)
    expect(all).toMatchObject({ workspace: null, panelRunning: true })
    expect(all.servers.map((row: { workspaceId: string, id: string }) => `${row.workspaceId}/${row.id}`)).toEqual(['default/web', 'media/db', 'media/ok'])
    expect((await runCli(['ls', '--all'])).stdout).toMatch(/^media +db +crashed +— +node a\.js$/m)

    const both = await runCli(['ls', '--all', '-w', 'media'])
    expect(both.status).toBe(1)
    expect(both.stdout).toBe('')
    expect(both.stderr).toContain('--workspace')
  })

  it('keeps last-known rows without claiming an invalid workspace is complete', async () => {
    writeRuntime((await routes({
      '/_hh/api/state': { body: { workspaces: [{ id: 'default', servers: [web], configError: 'bad config' }, { id: 'media', servers: [db] }] } },
      '/_hh/servers': servers,
    })).url)
    for (const flags of [[], ['--all']]) {
      const result = await runCli(['ls', ...flags, '--json'])
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('bad config')
      const report = JSON.parse(result.stdout)
      expect(report.unreadableWorkspaces).toEqual(['default'])
      expect(report.servers[0].id).toBe('web')
    }
  })

  it.each([{ inventory: undefined }, { inventory: [{ id: ' ' }] }])('rejects incomplete server inventory %j', async ({ inventory }) => {
    writeRuntime((await routes({
      '/_hh/api/state': { body: { workspaces: [{ id: 'default', servers: inventory }] } },
      '/_hh/servers': { body: { workspaceId: 'default', servers: inventory } },
    })).url)
    for (const flags of [[], ['--all']]) {
      const result = await runCli(['ls', ...flags, '--json'])
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
    }
  })

  it('says an older panel cannot list every workspace', async () => {
    writeRuntime((await routes({})).url)
    const result = await runCli(['ls', '--all'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('restart it on this release')
  })
})

describe('ls with the panel down', () => {
  it('lists every workspace, with nothing live claimed', async () => {
    declare({ default: ['web'], media: ['db'] })
    const [all, one] = await Promise.all([runCli(['ls', '--all', '--json']), runCli(['ls', '--json'])])
    expect(all.status, all.stderr).toBe(0)
    const parsed = JSON.parse(all.stdout)
    expect(parsed).toMatchObject({ workspace: null, panelRunning: false })
    expect(parsed.servers).toHaveLength(2)
    expect(parsed.servers[1]).toMatchObject({ workspaceId: 'media', id: 'db', status: null, health: null, url: null, pid: null, lastError: null, restartRequired: null })
    expect(JSON.parse(one.stdout).otherWorkspaces).toEqual([{ id: 'media', servers: 1 }])
  })

  it('prints the rest when one workspace cannot be read, names it, and exits 1', async () => {
    declare({ default: ['web'], media: null })
    const [all, one] = await Promise.all([runCli(['ls', '--all', '--json']), runCli(['ls'])])
    expect(all.status).toBe(1)
    expect(JSON.parse(all.stdout)).toMatchObject({ servers: [{ id: 'web' }], unreadableWorkspaces: ['media'] })
    expect(all.stderr).toContain('"media"')
    // One workspace that reads is answered in full: the other is only a pointer.
    expect(one.status, one.stderr).toBe(0)
    expect(one.stdout).toContain('media (cannot be read)')
  })

  it('exits 1 when the list of workspaces itself cannot be read', async () => {
    declare({ default: ['web'] })
    fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), '{ broken')
    const [all, one] = await Promise.all([runCli(['ls', '--all']), runCli(['ls', '--json'])])
    expect(all.status).toBe(1)
    expect(all.stdout).toContain('web')
    expect(all.stderr).toContain('workspaces.json')
    expect(JSON.parse(one.stdout)).not.toHaveProperty('otherWorkspaces')
  })
})

describe('ls --port', () => {
  async function listener(): Promise<{ port: number, close: () => void }> {
    const server = net.createServer(socket => socket.destroy())
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    return { port: (server.address() as net.AddressInfo).port, close: () => server.close() }
  }

  it('keeps the rows that declare the port and marks the pid the panel supervises', async () => {
    const { port, close } = await listener()
    // This process is the listener, so claim it as a server's.
    const mine = { ...web, status: 'running', pid: process.pid, config: config(port) }
    const other = { ...db, id: 'same', config: config(port) }
    writeRuntime((await routes({ '/_hh/api/state': { body: { workspaces: [{ id: 'default', servers: [mine] }, { id: 'media', servers: [db, other] }] } } })).url)
    try {
      const parsed = JSON.parse((await runCli(['ls', '--port', String(port), '--json'])).stdout)
      expect(parsed.servers.map((row: { id: string }) => row.id)).toEqual(['web', 'same'])
      expect(parsed.workspace).toBeNull()
      expect(parsed.port).toMatchObject({ number: port, listening: true })
      // No `lsof`/`fuser` on this machine means no pid to name, which is an answer too.
      if (parsed.port.pids.length > 0)
        expect(parsed.port).toMatchObject({ pids: [process.pid], owners: [{ pid: process.pid, workspaceId: 'default', id: 'web' }] })
    }
    finally {
      close()
    }
  })

  it('answers for a port nobody declares or holds, with the panel down', async () => {
    declare({ default: ['web'] })
    const { port, close } = await listener()
    close()
    const result = await runCli(['ls', '--port', String(port)])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain(`no server declares port ${port}`)
    expect(result.stdout).toContain(`port ${port}: nothing listens on it`)
  })

  it('refuses what is not a port, and a workspace', async () => {
    const results = await Promise.all([['0'], ['65536'], ['1e3'], ['web'], ['4000', '-w', 'media']].map(args => runCli(['ls', '--port', ...args])))
    for (const result of results) {
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
    }
  })

  it('says whose each pid is, and when nobody can tell', () => {
    const use = { number: 80, listening: true, pids: [1, 2, 3], owners: [{ pid: 1, workspaceId: 'media', id: 'db' }, { pid: 2, panel: true as const }] }
    expect(portLine(use, true)).toBe('port 80: in use by pid 1 (media/db), pid 2 (this panel), pid 3 (not supervised by this panel)')
    expect(portLine({ number: 80, listening: true, pids: [3] }, false)).toBe('port 80: in use by pid 3')
    expect(portLine({ number: 80, listening: true, pids: [] }, true)).toBe('port 80: in use, owner not visible to this user')
  })
})

describe('the table', () => {
  it('adds a workspace column only across workspaces', () => {
    const row = rowFromView({ id: 'web', status: 'running', health: 'healthy', config: config(1) }, 'media')
    expect(lsLines([row])[0]).toMatch(/^ID +STATUS/)
    expect(lsLines([row], { workspaces: true })).toEqual(['WORKSPACE  ID   STATUS   PORT  COMMAND', 'media      web  running  1     node a.js'])
  })

  it('counts in words, and says nothing with no other workspace', () => {
    expect(otherWorkspacesLine([])).toBeNull()
    expect(otherWorkspacesLine([{ id: 'a', servers: 1 }, { id: 'b', servers: 0 }, { id: 'c', servers: 4, needingAttention: 2 }])).toContain('a (1 server), b (0 servers), c (4 servers, 2 need attention)')
  })
})
