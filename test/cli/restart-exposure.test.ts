import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../support/run-cli'

const homes: string[] = []
afterEach(() => {
  for (const home of homes.splice(0))
    fs.rmSync(home, { recursive: true, force: true })
})

function home(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-restart-exposure-'))
  homes.push(dir)
  return dir
}

describe('a bind the panel would refuse', () => {
  it('is refused by restart before down runs', () => {
    const dir = home()
    const result = runCli(['restart', '--host', 'lan'], { home: dir, env: { NO_COLOR: '1' } })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('refusing to restart')
    expect(result.stderr).toContain('first-run secret')
    expect(result.stderr).toContain('nothing was stopped')
    expect(result.stdout).toBe('')
    expect(fs.existsSync(path.join(dir, '.hh', '.control-secrets.json'))).toBe(false)
  })

  it('is refused by up before a daemon is spawned', () => {
    const dir = home()
    const result = runCli(['up', '--host', 'lan'], { home: dir, env: { NO_COLOR: '1' } })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/refusing to start: can't listen on lan while the panel still has its first-run secret — run `.+ account secret <id>`/)
    expect(fs.existsSync(path.join(dir, '.hh', 'run.json'))).toBe(false)
  })
})
