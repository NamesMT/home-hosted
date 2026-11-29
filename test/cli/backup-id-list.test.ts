import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runCli } from '../support/run-cli'

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-ids-'))
  const hh = path.join(home, '.hh')
  fs.mkdirSync(path.join(hh, 'default'), { recursive: true })
  fs.writeFileSync(path.join(hh, 'settings.json'), '{"meta":{"writtenBy":"test","schema":2},"control":{}}\n')
  fs.writeFileSync(path.join(hh, 'workspaces.json'), '{"workspaces":[{"id":"default","label":"default"}]}\n')
  fs.writeFileSync(path.join(hh, 'default', 'settings.json'), '{"meta":{"writtenBy":"test","schema":2}}\n')
  const data = path.join(home, 'data')
  fs.mkdirSync(data, { recursive: true })
  fs.writeFileSync(path.join(data, 'f.txt'), 'x')
  fs.writeFileSync(path.join(hh, 'default', 'servers.config.json'), `${JSON.stringify({
    meta: { writtenBy: 'test', schema: 2 },
    servers: [{ id: 'db', command: 'node', backupPaths: [data] }],
  })}\n`)
  return home
}

describe('the no-flag refusal lists real ids', () => {
  it('names the leaves, not only the coarse entry ids', () => {
    const home = makeHome()
    try {
      const failure = runCli(['backup', 'create'], { home })
      expect(failure.status, failure.stderr).toBe(1)

      expect(failure.output).toContain('workspace:default')
      expect(failure.output).toContain('workspace:default:servers')
      expect(failure.output).toContain('workspace:default:data:')
      expect(failure.output, 'a person needs to see that one secret can be left out alone').toContain('global:secrets')
    }
    finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  }, 60_000)
})
