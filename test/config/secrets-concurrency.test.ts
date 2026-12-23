import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SecretsStore } from '#src/config/secrets'

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/** The panel's store and the CLI's, on one file. */
function pair(): { dir: string, panel: SecretsStore, cli: SecretsStore } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-secrets-'))
  dirs.push(dir)
  const file = path.join(dir, '.control-secrets.json')
  return { dir, panel: new SecretsStore(file, undefined, 'global'), cli: new SecretsStore(file, undefined, 'global') }
}

describe('two processes writing one secrets file', () => {
  it('does not bring a replaced secret back with a write that had read the old one', () => {
    const { panel, cli } = pair()
    const { secret } = panel.createAccount({ id: 'bot', scopes: ['read'] })
    const rename = fs.renameSync
    let refused: unknown
    // The other process tries at the worst moment: this write has read, and is about to replace.
    vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
      vi.spyOn(Atomics, 'wait').mockImplementation(() => 'timed-out')
      const now = Date.now()
      vi.spyOn(Date, 'now').mockReturnValueOnce(now - 60_000)
      try {
        cli.setAccountSecret('bot', 'replacement', { generated: true })
      }
      catch (error) {
        refused = error
      }
      rename(from, to)
    })
    panel.markAccountUsed('bot')
    vi.restoreAllMocks()
    expect(String(refused), 'it waits its turn instead of being overwritten').toContain('another process is writing')

    cli.setAccountSecret('bot', 'replacement', { generated: true })
    panel.updateAccount('bot', { label: 'Bot' })
    expect(panel.verifyAccountSecret('bot', 'replacement')).toBe(true)
    expect(panel.verifyAccountSecret('bot', secret)).toBe(false)
  })

  it('loses no write when many processes find the lock a dead one left', async () => {
    const { dir, panel } = pair()
    panel.createAccount({ id: 'first', scopes: ['read'] })
    // A URL: `import()` takes a `D:` path for a scheme.
    const module = pathToFileURL(path.resolve('src/config/secrets.ts')).href
    const go = path.join(dir, 'go')
    const script = `
      const fs = await import('node:fs')
      const { SecretsStore } = await import(${JSON.stringify(module)})
      const store = new SecretsStore(${JSON.stringify(path.join(dir, '.control-secrets.json'))}, undefined, 'global')
      process.stdout.write('ready')
      while (!fs.existsSync(${JSON.stringify(go)})) await new Promise(resolve => setTimeout(resolve, 2))
      store.createAccount({ id: process.argv[1], scopes: ['read'] })`
    const ids = ['a', 'b', 'c', 'd', 'e', 'f']
    const children = ids.map(id => spawn(process.execPath, ['--import=tsx', '--input-type=module', '-e', script, id], { stdio: ['ignore', 'pipe', 'inherit'] }))
    const exits = children.map(async child => await new Promise(resolve => child.on('close', resolve)))
    // A child that dies before it is ready fails the exit check below instead of hanging here.
    await Promise.all(children.map(async (child, i) => await Promise.race([new Promise(resolve => child.stdout.once('data', resolve)), exits[i]])))
    fs.writeFileSync(path.join(dir, 'secrets.lock'), JSON.stringify({ pid: 4_194_303, startedAt: Date.now(), action: 'killed' }))
    fs.writeFileSync(go, '')
    expect(await Promise.all(exits)).toEqual(ids.map(() => 0))
    expect(panel.listAccounts().map(account => account.id).sort()).toEqual([...ids, 'first'])
    expect(fs.readdirSync(dir).filter(name => name.includes('lock'))).toEqual([])
  }, 30_000)

  it('records a use at most once a minute, and never waits for the lock to do it', () => {
    const { dir, panel } = pair()
    panel.createAccount({ id: 'bot', scopes: ['read'] })
    panel.markAccountUsed('bot', 1_000_000)
    panel.markAccountUsed('bot', 1_030_000)
    expect(panel.account('bot')!.lastUsedAt).toBe(1_000_000)
    panel.markAccountUsed('bot', 1_061_000)
    expect(panel.account('bot')!.lastUsedAt).toBe(1_061_000)

    fs.writeFileSync(path.join(dir, 'secrets.lock'), JSON.stringify({ pid: process.pid, startedAt: Date.now(), action: 'test' }))
    const started = performance.now()
    expect(() => panel.markAccountUsed('bot')).toThrow(/another process/)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
