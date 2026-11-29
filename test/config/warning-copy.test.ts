import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { WorkspaceStore } from '#src/config/store'
import { stockCopy } from '../helpers/stock-copy'
import { configJson } from '../support/config-fixture'

describe('the config-warning notice', () => {
  it('does not narrow its heading to one kind of warning', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-warncopy-'))
    try {
      const servers = path.join(dir, 'servers.config.json')
      fs.writeFileSync(servers, configJson({ servers: [{ id: 'app', command: 'node', dependsOn: ['ghost'], notARealKey: 1 }] }))
      const store = new WorkspaceStore('default', path.join(dir, 'settings.json'), servers)
      store.load()

      expect(store.configWarnings.some(w => w.includes('depends on unknown server'))).toBe(true)
      expect(store.configWarnings.some(w => w.includes('unrecognized key'))).toBe(true)
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }

    const heading = stockCopy('views.settings.configWarningTitle')
    expect(heading, 'the heading describes one kind while the body may hold another').not.toContain('keys in this workspace\'s config are not recognized')
    expect(heading).toContain('config has a warning')
  })
})
