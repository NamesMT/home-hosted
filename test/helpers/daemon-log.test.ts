import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { rotateLog } from '#src/helpers/daemon-log'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/** A file of `size` bytes named as the log the panel redirects its stderr into. */
function logFile(size: number): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-rotate-'))
  dirs.push(dir)
  const file = path.join(dir, 'home-hosted.log')
  fs.writeFileSync(file, 'x'.repeat(size))
  return file
}

const CAP = 5 * 1024 * 1024

describe('rotateLog', () => {
  it('leaves a log below the cap alone', () => {
    const file = logFile(CAP - 1)
    rotateLog(file)
    expect(fs.existsSync(file)).toBe(true)
    expect(fs.existsSync(`${file}.1`)).toBe(false)
  })

  /** The cap is what stops a long-running panel from filling the disk with its own console output. */
  it('moves a log at the cap aside and keeps exactly one previous file', () => {
    const file = logFile(CAP)
    rotateLog(file)
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.statSync(`${file}.1`).size).toBe(CAP)

    // A second rotation replaces the previous file rather than accumulating copies.
    fs.writeFileSync(file, 'y'.repeat(CAP))
    rotateLog(file)
    expect(fs.statSync(`${file}.1`).size).toBe(CAP)
    expect(fs.existsSync(`${file}.2`)).toBe(false)
  })

  it('does nothing when the file does not exist', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-rotate-'))
    dirs.push(dir)
    expect(() => rotateLog(path.join(dir, 'missing.log'))).not.toThrow()
  })
})
