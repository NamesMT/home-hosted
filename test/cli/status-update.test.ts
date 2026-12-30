import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { beforeAll, describe, expect, it } from 'vitest'
import { root, smokeHome } from '../support/cli-smoke'

/** A panel that died, so `status` prints its rows without one having to run. */
const home = smokeHome('hh-status-update-')
const hh = path.join(home, '.hh')
const write = (name: string, value: unknown): void => fs.writeFileSync(path.join(hh, name), JSON.stringify(value))

/** `status` under a guard that fails it for loading the registry client or calling `fetch`. */
function status(...args: string[]): string {
  const guard = `import { registerHooks } from 'node:module'
    globalThis.fetch = () => { throw new Error('status made a request') }
    registerHooks({ resolve(id, ctx, next) {
      if (id.includes('npm-registry')) throw new Error('status loaded the registry client')
      return next(id, ctx)
    } })`
  const result = spawnSync(process.execPath, ['--import', 'tsx', '--import', `data:text/javascript,${encodeURIComponent(guard)}`, 'src/cli.ts', 'status', '--home', home, ...args], { cwd: root, encoding: 'utf8', timeout: 20_000 })
  expect(result.stderr).toBe('')
  return result.stdout
}

beforeAll(() => {
  fs.mkdirSync(hh, { recursive: true })
  write('run.json', { version: '0.24.0', pid: 2_147_483_646, url: 'http://127.0.0.1:1', probeUrl: 'http://127.0.0.1:1', protocol: 'http', port: 1, bindHost: '127.0.0.1', startedAt: 1, projectDir: home, dataRoot: home, configPath: hh, logFile: path.join(hh, 'x.log'), token: 'token' })
  write('update-check.json', {
    nextAt: 1,
    checkedAt: 1,
    latest: '0.25.0',
    notes: [{ version: '0.24.0', text: 'already done' }, { version: '0.25.0', text: 'Run \u001B[2Jmigrate' }],
    error: null,
  })
})

describe('status and the cached update', () => {
  it('names the release, the way to update and what must be done, without a request', () => {
    write('settings.json', { control: { updateCheck: true } })
    const text = status()
    expect(text).toMatch(/update +home-hosted 0\.25\.0 is out/)
    expect(text).toContain('npm install -g home-hosted@latest')
    expect(text).toContain('https://github.com/NamesMT/home-hosted/releases/tag/v0.25.0')
    expect(text).toContain('you must act (0.25.0) Run [2Jmigrate')
    expect(text).not.toContain('already done')
    expect(JSON.parse(status('--json')).update).toMatchObject({ available: true, latest: '0.25.0', notes: [{ version: '0.25.0' }] })
  })

  it('says nothing while the check is off, whatever is cached', () => {
    write('settings.json', { control: {} })
    expect(status()).not.toContain('0.25.0')
    expect(JSON.parse(status('--json'))).not.toHaveProperty('update')
  })
})

it('does not offer a stale run record as a live upgrade target', () => {
  const report = JSON.parse(status('--upgrade'))
  expect(report).toMatchObject({ panelVersion: null, inventoryAvailable: false, comparison: 'unknown', update: null })
  expect(report).not.toHaveProperty('token')
  expect(report).not.toHaveProperty('logFile')
})
