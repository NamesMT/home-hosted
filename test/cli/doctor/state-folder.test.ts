import type { StateFolderFacts } from '#src/cli/doctor/state-folder'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterAll, describe, expect, it } from 'vitest'
import { readStateFolder, stateFolderFindings } from '#src/cli/doctor/state-folder'

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-doctor-state-'))
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))

function facts(over: Partial<StateFolderFacts> = {}): StateFolderFacts {
  return {
    dir: '/home/x/.hh',
    exists: true,
    isDirectory: true,
    writable: true,
    mode: 0o700,
    secrets: [{ path: '/home/x/.hh/run.json', mode: 0o600 }],
    platform: 'linux',
    ...over,
  }
}
const answers = (over: Partial<StateFolderFacts>): string[] => stateFolderFindings(facts(over)).map(entry => `${entry.id}:${entry.status}`)

describe('the state folder check', () => {
  it('passes an owner-only, writable folder', () => {
    expect(answers({})).toEqual(['state.folder:ok', 'state.permissions:ok'])
  })

  it('warns for a folder others can open and reports a secret file they can read', () => {
    const found = stateFolderFindings(facts({ mode: 0o755, secrets: [{ path: '/home/x/.hh/run.json', mode: 0o644 }] }))
    expect(found.map(entry => entry.status)).toEqual(['ok', 'warning', 'problem'])
    expect(found[1]!.fix).toContain('chmod 700')
    expect(found[2]!.fix).toMatch(/chmod 600 .*run\.json/)
  })

  it('reads no mode bits on Windows', () => {
    expect(answers({ platform: 'win32', mode: 0o777, secrets: [{ path: 'C:\\x', mode: 0o666 }] })).toEqual(['state.folder:ok'])
  })

  it('reports a folder that cannot be written, and warns about a home never set up', () => {
    expect(answers({ writable: false })[0]).toBe('state.folder:problem')
    expect(answers({ exists: false })).toEqual(['state.folder:warning'])
    expect(answers({ isDirectory: false })).toEqual(['state.folder:problem'])
  })

  it('reads only the secret files that exist, and creates nothing', () => {
    const missing = path.join(scratch, 'absent')
    expect(readStateFolder(missing, [path.join(missing, 'run.json')])).toMatchObject({ exists: false, secrets: [] })
    expect(fs.existsSync(missing)).toBe(false)
    const file = path.join(scratch, 'secret')
    fs.writeFileSync(file, '')
    expect(readStateFolder(scratch, [file, missing]).secrets.map(entry => entry.path)).toEqual([file])
  })

  it.skipIf(process.platform === 'win32')('reads the real mode bits', () => {
    const file = path.join(scratch, 'open')
    fs.writeFileSync(file, '')
    fs.chmodSync(file, 0o640)
    expect(readStateFolder(scratch, [file]).secrets[0]!.mode).toBe(0o640)
  })
})
