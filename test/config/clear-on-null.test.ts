import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import { applyPatch, mergeGroup } from '#src/config/patch'
import { WorkspaceStore } from '#src/config/store'
import { serverPatchSchema } from '#src/shared/contracts'
import { configJson } from '../support/config-fixture'

/** An absent key is the only spelling that makes `label ?? id` fall back to the id; `''` does not. */
describe('clearing a key with null', () => {
  it('removes it at the top level, as it already did inside a group', () => {
    const target: Record<string, unknown> = { label: 'Demo', command: 'node', health: { enabled: true, intervalMs: 5000 } }

    applyPatch(target, { label: null }, new Set(['health']))
    expect('label' in target, 'a cleared top-level key must be gone, not null').toBe(false)
    expect(target.label ?? 'web').toBe('web')

    applyPatch(target, { health: { intervalMs: null } }, new Set(['health']))
    expect(target.health).toEqual({ enabled: true })
    expect(mergeGroup({ a: 1 }, { a: null })).toEqual({})
  })

  it('clears nothing, and stores no null, in a group the target does not have yet', () => {
    const target: Record<string, unknown> = { command: 'node' }
    applyPatch(target, { health: { http: { path: null }, intervalMs: 9000 } }, new Set(['health']))
    expect(target.health).toEqual({ http: {}, intervalMs: 9000 })
  })

  it('is what the server patch schema lets a merged group\'s key say', () => {
    expect(serverPatchSchema({ health: { http: { path: null }, mode: null }, restart: { maxRetries: null }, stop: { graceMs: null } })).not.toBeInstanceOf(type.errors)
    // A group replaced whole has no key-by-key clear, so it still refuses null inside.
    expect(serverPatchSchema({ resources: { maxRssBytes: null } })).toBeInstanceOf(type.errors)
  })

  it('still ignores an undefined value, and still sets a real one', () => {
    const target: Record<string, unknown> = { label: 'Demo' }
    applyPatch(target, { label: undefined }, new Set())
    expect(target.label).toBe('Demo')
    applyPatch(target, { label: 'Renamed' }, new Set())
    expect(target.label).toBe('Renamed')
  })
})

/** `port: null` means "no port"; parse normalises an absent key back to null, so removing it is safe. */
describe('a field where null is a value', () => {
  it('reads the same whether the key is absent or explicitly null', () => {
    for (const entry of [{ id: 'web', command: 'node', port: null }, { id: 'web', command: 'node' }]) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-nullvalue-'))
      try {
        const file = path.join(dir, 'servers.config.json')
        fs.writeFileSync(file, configJson({ servers: [entry] }))
        const store = new WorkspaceStore('default', path.join(dir, 'settings.json'), file)
        store.load()
        expect(store.getServer('web')?.port, JSON.stringify(entry)).toBeNull()
      }
      finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('and clearing it through the store removes the key, still reading as null', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-nullclear-'))
    try {
      const file = path.join(dir, 'servers.config.json')
      fs.writeFileSync(file, configJson({ servers: [{ id: 'web', command: 'node', port: 4000 }] }))
      const store = new WorkspaceStore('default', path.join(dir, 'settings.json'), file)
      store.load()

      store.updateServer('web', { port: null } as never)
      expect(store.getServer('web')?.port).toBeNull()
      expect(fs.readFileSync(file, 'utf8')).not.toContain('"port"')
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('a null written by hand', () => {
  it('loads, and reads as no label', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-hand-null-'))
    try {
      const file = path.join(dir, 'servers.config.json')
      fs.writeFileSync(file, configJson({
        servers: [
          { id: 'web', command: 'node', label: null, port: null, bootstrap: null },
          { id: 'api', command: 'node', label: 'API' },
        ],
      }))
      const store = new WorkspaceStore('default', path.join(dir, 'settings.json'), file)
      store.load()

      expect(store.configError, 'a null label must not refuse the config').toBeNull()
      expect(store.getServer('api')?.label, 'the other entry survives').toBe('API')

      const web = store.getServer('web')
      expect(web).toBeDefined()
      expect(web?.label).toBeUndefined()
      expect(web?.label ?? web?.id).toBe('web')
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

/** Both UIs validate with `serverPatchSchema` before saving, so it must accept the null that clears a key. */
describe('the patch schema accepts the null the editor sends', () => {
  it('takes null for label, and still refuses anything undeclared', () => {
    expect(serverPatchSchema({ label: null }) instanceof type.errors, 'clearing must be expressible').toBe(false)
    expect(serverPatchSchema({ label: 'Renamed' }) instanceof type.errors).toBe(false)
    expect(serverPatchSchema({ nope: 1 }) instanceof type.errors).toBe(true)
  })

  it('reaches the store, so the key is removed rather than nulled', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-clear-label-'))
    try {
      const file = path.join(dir, 'servers.config.json')
      fs.writeFileSync(file, configJson({ servers: [{ id: 'web', command: 'node', label: 'Demo' }] }))
      const store = new WorkspaceStore('default', path.join(dir, 'settings.json'), file)
      store.load()

      store.updateServer('web', { label: null })
      expect(store.getServer('web')?.label, 'the display falls back to the id').toBeUndefined()
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).servers[0], 'the key is absent in the file').not.toHaveProperty('label')
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
