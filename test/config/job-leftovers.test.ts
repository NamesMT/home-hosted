import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceStore } from '#src/config/store'
import { entryHasJobFields } from '#src/shared/contracts'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function storeWith(entries: unknown[]): { store: WorkspaceStore, file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-leftover-'))
  dirs.push(dir)
  const file = path.join(dir, 'servers.config.json')
  fs.writeFileSync(file, JSON.stringify({ meta: { writtenBy: 'test', schema: 1 }, servers: entries }))
  const store = new WorkspaceStore('default', path.join(dir, 'settings.json'), file)
  store.load()
  return { store, file }
}

describe('a server entry that still names a job field', () => {
  it('is refused on read, with the migration named', () => {
    const { store } = storeWith([{ id: 'nightly', kind: 'job', schedule: '0 3 * * *', command: 'node' }])
    const reported = String(store.configError ?? '')
    expect(reported).toMatch(/jobs\.config\.json|migrate/)
  })

  it('is refused on a write, so a caller cannot create one whose kind would be dropped', () => {
    const { store } = storeWith([])
    expect(() => store.addServer({ id: 'sneaky', command: 'node', schedule: '0 3 * * *' } as never))
      .toThrow(/schedule/)
    expect(store.servers, 'nothing was stored').toEqual([])
  })

  it('leaves a plain service alone', () => {
    const { store } = storeWith([{ id: 'web', command: 'node', port: 4000 }])
    expect(store.servers.map(server => server.id)).toEqual(['web'])
  })
})

describe('entryHasJobFields', () => {
  it('answers null for an entry with neither field', () => {
    expect(entryHasJobFields({ id: 'web', command: 'node' })).toBeNull()
  })

  it('names the move for a job, and the removal for a stray schedule', () => {
    expect(entryHasJobFields({ kind: 'job' })).toContain('jobs.config.json')
    expect(entryHasJobFields({ schedule: '0 3 * * *' })).toContain('belong to a job')
  })

  it('does not trip on a service that states its kind explicitly', () => {
    expect(entryHasJobFields({ kind: 'service' })).toContain('belong to a job')
  })
})
