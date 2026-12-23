import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { followLog, logLines, readLog, rotateInPlace, rotateLog } from '#src/helpers/daemon-log'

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

/**
 * The daemon's stdout is an inherited descriptor, so a rename moves the writer with the file. These
 * use a real child process holding the same descriptor, which is what the panel actually is.
 */
describe('rotateInPlace', () => {
  /** Write one line through a descriptor the test opened, the way the daemon writes its console. */
  function writeThrough(fd: number, text: string): void {
    const child = spawnSync(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(text)})`], { stdio: ['ignore', fd, fd] })
    expect(child.status, `child exit ${child.status}`).toBe(0)
  }

  const blockSize = 1024 * 1024
  /** Fill the active log past the cap through the same descriptor, as a chatty daemon would. */
  function fillThrough(fd: number): void {
    const chunk = 'x'.repeat(blockSize)
    for (let index = 0; index < 5; index += 1)
      fs.writeSync(fd, chunk)
  }

  it('keeps the running writer writing to the active file, across two rotations', () => {
    const file = logFile(0)
    const fd = fs.openSync(file, 'a', 0o600)
    try {
      fillThrough(fd)
      rotateInPlace(file)
      writeThrough(fd, 'after the first rotation\n')
      // The log fills again, so the next check has something to rotate.
      fillThrough(fd)
      rotateInPlace(file)
      writeThrough(fd, 'after the second rotation\n')

      // The bug this covers: a rename left no active file and moved later output into the backup.
      expect(fs.existsSync(file)).toBe(true)
      expect(fs.readFileSync(file, 'utf8')).toContain('after the second rotation')
      // The backup is the capped tail of what was written since, not an unbounded history.
      expect(fs.statSync(`${file}.1`).size).toBeLessThanOrEqual(5 * 1024 * 1024)
    }
    finally {
      fs.closeSync(fd)
    }
  })

  it('preserves the active log mode and restricts the rotated backup on POSIX', () => {
    const file = logFile(CAP)
    const backup = `${file}.1`
    const originalMode = fs.statSync(file).mode & 0o777
    fs.writeFileSync(backup, 'old log')
    fs.chmodSync(backup, 0o644)

    rotateInPlace(file)

    expect(fs.readFileSync(file, 'utf8')).toBe('')
    expect(fs.statSync(file).mode & 0o777).toBe(originalMode)
    expect(fs.readFileSync(backup).length).toBe(CAP)
    // Windows exposes a read-only flag through chmod, not POSIX group and other bits.
    if (process.platform === 'win32')
      expect(fs.statSync(backup).mode & 0o600).toBe(0o600)
    else
      expect(fs.statSync(backup).mode & 0o777).toBe(0o600)
  })

  it('leaves a log below the cap alone, and one that does not exist alone', () => {
    const small = logFile(CAP - 1)
    rotateInPlace(small)
    expect(fs.existsSync(`${small}.1`)).toBe(false)
    expect(fs.statSync(small).size).toBe(CAP - 1)

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-rotate-'))
    dirs.push(dir)
    expect(() => rotateInPlace(path.join(dir, 'missing.log'))).not.toThrow()
    expect(fs.existsSync(path.join(dir, 'missing.log'))).toBe(false)
  })
})

function written(content: string): string {
  const file = logFile(0)
  fs.writeFileSync(file, content)
  return file
}

describe('a character on a read boundary', () => {
  it('survives a tail longer than one block', () => {
    // Three bytes each, so 64 KB blocks counted from the end cut some of them in two.
    const line = '€'.repeat(100_000)
    expect(readLog(written(`${line}\nend\n`), 2)).toEqual([line, 'end'])
  })

  it('survives a rotation cut inside it', () => {
    const file = written('')
    const bytes = Buffer.from('a€b\n')
    fs.writeFileSync(`${file}.1`, bytes.subarray(0, 2))
    fs.writeFileSync(file, bytes.subarray(2))
    expect(readLog(file, 5)).toEqual(['a€b'])
  })

  it('survives a poll that catches half of it', async () => {
    const file = written('')
    const chunks: string[] = []
    const following = followLog(file, 10, chunk => chunks.push(chunk), 20)
    const bytes = Buffer.from('a€b\n')
    await new Promise(resolve => setTimeout(resolve, 50))
    fs.appendFileSync(file, bytes.subarray(0, 2))
    await new Promise(resolve => setTimeout(resolve, 120))
    fs.appendFileSync(file, bytes.subarray(2))
    await new Promise(resolve => setTimeout(resolve, 120))
    process.emit('SIGINT')
    await following
    expect(chunks.join('')).toBe('a€b\n')
  })
})

describe('followLog hands its opening lines the byte it follows from', () => {
  it('neither misses nor repeats a line written while they are read', async () => {
    const file = written('one\n')
    const chunks: string[] = []
    const following = followLog(file, 10, chunk => chunks.push(chunk), 20, (end) => {
      fs.appendFileSync(file, 'two\n')
      return [...logLines(file, end)]
    })
    await new Promise(resolve => setTimeout(resolve, 150))
    process.emit('SIGINT')
    await following
    expect(chunks.join('')).toBe('one\ntwo\n')
    expect(readLog(file, 5, 4)).toEqual(['one'])
  })
})

describe('followLog misses nothing written just before a rotation', () => {
  async function following(first: string, rotate: (file: string) => void): Promise<string> {
    const file = written(first)
    const chunks: string[] = []
    const done = followLog(file, 1, chunk => chunks.push(chunk), 20)
    await new Promise(resolve => setTimeout(resolve, 60))
    // Synchronous, so no poll falls between the last lines and the rotation.
    rotate(file)
    await new Promise(resolve => setTimeout(resolve, 150))
    process.emit('SIGINT')
    await done
    return chunks.join('')
  }

  it('by rename, even when the new file is already longer than the old one', async () => {
    expect(await following('one\n', (file) => {
      fs.appendFileSync(file, 'two\n')
      fs.renameSync(file, `${file}.1`)
      fs.writeFileSync(file, 'three, in a longer file\n')
    })).toBe('one\ntwo\nthree, in a longer file\n')
  })

  it('by truncation in place, when the copy holds only the end of the file', async () => {
    const line = `${'x'.repeat(1023)}\n`
    const first = `${line.repeat(5 * 1024)}one\n`
    expect(await following(first, (file) => {
      fs.appendFileSync(file, 'two €\n')
      rotateInPlace(file)
      fs.appendFileSync(file, 'three\n')
    })).toBe('one\ntwo €\nthree\n')
  })
})
