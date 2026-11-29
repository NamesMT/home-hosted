import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceStore } from '#src/config/store'
import { configJson } from '../support/config-fixture'

/** Pins that the store reads through the BOM-tolerant decoder, not a bare `readFileSync(file, 'utf8')`. */

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-bom-store-'))
  dirs.push(dir)
  return dir
}

/** What PowerShell 5.1's `Set-Content -Encoding UTF8` and Notepad's BOM save produce. */
function withUtf8Bom(text: string): string {
  return `\uFEFF${text}`
}

function storeWith(serversText: string, settingsText?: string) {
  const dir = scratch()
  const servers = path.join(dir, 'servers.config.json')
  fs.writeFileSync(servers, serversText)
  const settings = path.join(dir, 'settings.json')
  if (settingsText !== undefined)
    fs.writeFileSync(settings, settingsText)
  const store = new WorkspaceStore('default', settings, servers)
  store.load()
  return store
}

describe('a config saved by a Windows editor', () => {
  it('loads a servers file that carries a byte-order mark', () => {
    const store = storeWith(withUtf8Bom(configJson({ servers: [{ id: 'app', command: 'node' }] })))

    expect(store.configError, 'a BOM must not read as broken JSON').toBeNull()
    expect(store.servers.map(server => server.id)).toEqual(['app'])
  })

  it('loads a workspace settings file that carries a byte-order mark', () => {
    const store = storeWith(
      configJson({ servers: [] }),
      withUtf8Bom(configJson({ logs: { keep: 7 } })),
    )

    expect(store.configError).toBeNull()
    expect(store.config.logs.keep).toBe(7)
  })

  it('still reports genuinely unparseable JSON, so the mark is not a blanket rescue', () => {
    const store = storeWith(withUtf8Bom('{ "servers": [ }'))

    expect(store.configError).toContain('cannot parse')
  })

  it('keeps the running config when a BOM\'d edit is broken, as it does for any bad edit', () => {
    const dir = scratch()
    const servers = path.join(dir, 'servers.config.json')
    fs.writeFileSync(servers, configJson({ servers: [{ id: 'app', command: 'node' }] }))
    const store = new WorkspaceStore('default', path.join(dir, 'settings.json'), servers)
    store.load()
    expect(store.servers.map(server => server.id)).toEqual(['app'])

    fs.writeFileSync(servers, withUtf8Bom('{ "servers": [ }'))
    const reloaded = store.reloadFromDisk()

    expect(reloaded.error).toContain('cannot parse')
    expect(store.servers.map(server => server.id), 'a broken edit must not disturb the running config').toEqual(['app'])
  })
})
