import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nannyStatePath, writeNannyState } from '#src/providers/nanny'
import { appliedRecordPath, assertPortsFree } from '#src/services/proxy-ports'

// A capped engine: its port is busy and nobody can say by whom.
vi.mock(import('#src/providers/port'), async original => ({
  ...await original(),
  isPortFree: async () => false,
  listPortHolders: async () => [],
}))

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

/** No process has this pid: it is past the Linux and macOS limits, and odd, which Windows never uses. */
const DEAD_PID = 4_194_305

function stateDir(nannyPid: number, childPid: number): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-ports-'))
  dirs.push(dir)
  writeNannyState(nannyStatePath(dir, 'proxy'), { serverId: 'proxy', nannyPid, childPid, startedAt: Date.now(), logFile: '', heartbeatAt: Date.now() })
  fs.writeFileSync(appliedRecordPath(dir), JSON.stringify({ httpPort: 18080, httpsPort: null, at: Date.now() }))
  return dir
}

describe('assertPortsFree with a holder nobody can name', () => {
  it('takes the ports of an engine that outlived its nanny for its own, and only those', async () => {
    const dir = stateDir(DEAD_PID, process.pid)
    await expect(assertPortsFree(dir, 18080)).resolves.toBeUndefined()
    await expect(assertPortsFree(dir, 18443)).rejects.toMatchObject({ code: 'PROXY_PORT_IN_USE' })
  })

  it('refuses them once the engine is gone too', async () => {
    await expect(assertPortsFree(stateDir(DEAD_PID, DEAD_PID), 18080)).rejects.toMatchObject({ code: 'PROXY_PORT_IN_USE' })
  })
})
