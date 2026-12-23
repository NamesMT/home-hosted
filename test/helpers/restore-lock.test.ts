import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acquireRestoreLock, acquireStateLock, processBirthSync } from '#src/helpers/restore-lock'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-lock-'))
  dirs.push(dir)
  return dir
}

describe('the restore lock', () => {
  it('is taken, then refuses a second caller while the first holds it', () => {
    const dir = makeDir()
    const first = acquireRestoreLock(dir)
    expect('heldBy' in first).toBe(false)

    const second = acquireRestoreLock(dir)
    expect('heldBy' in second, 'a live holder must block').toBe(true)
    if ('heldBy' in second)
      expect(second.heldBy.pid).toBe(process.pid)

    if (!('heldBy' in first))
      first.release()
  })

  it('is free again after a release', () => {
    const dir = makeDir()
    const first = acquireRestoreLock(dir)
    if ('heldBy' in first)
      throw new Error('the first acquisition must succeed')
    first.release()
    expect(() => first.release()).not.toThrow()

    const again = acquireRestoreLock(dir)
    expect('heldBy' in again).toBe(false)
    if (!('heldBy' in again))
      again.release()
  })

  /** The holder is a real child process whose record is older than the birth-time tolerance. */
  it('keeps the lock for a live holder whose record is older than the birth tolerance', async () => {
    const dir = makeDir()
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', detached: true })
    child.unref()
    const pid = child.pid!
    try {
      fs.writeFileSync(path.join(dir, 'restore.lock'), `${JSON.stringify({ pid, startedAt: Date.now() - 10_000, action: 'restore', birthAt: processBirthSync(pid) })}\n`)
      const second = acquireRestoreLock(dir)
      const held = 'heldBy' in second
      // Only Linux compares birth times; elsewhere the cautious answer also keeps the lock.
      expect(held, 'a live holder keeps its lock however long it has been holding it').toBe(true)
      if (!held)
        second.release()
    }
    finally {
      try {
        process.kill(pid, 'SIGKILL')
      }
      catch {}
    }
  })

  it('takes over a lock whose holder is gone', () => {
    const dir = makeDir()
    fs.writeFileSync(path.join(dir, 'restore.lock'), `${JSON.stringify({ pid: 4_194_303, startedAt: Date.now(), action: 'restore' })}\n`)

    const taken = acquireRestoreLock(dir)
    expect('heldBy' in taken, 'a dead holder must not keep the lock forever').toBe(false)
    if (!('heldBy' in taken)) {
      expect(taken.replaced?.pid).toBe(4_194_303)
      taken.release()
    }
  })

  it('reclaims an update lock whose write was cut short, but only once its owner had time to finish', () => {
    const dir = makeDir()
    const file = path.join(dir, 'secrets.lock')
    fs.writeFileSync(file, '{"pid":')
    expect('heldBy' in acquireStateLock(dir, 'secrets.lock', 'test')).toBe(true)
    const old = new Date(Date.now() - 60_000)
    fs.utimesSync(file, old, old)
    const taken = acquireStateLock(dir, 'secrets.lock', 'test')
    expect('heldBy' in taken).toBe(false)
  })

  it('leaves a dead lock to the one already clearing it, unless that one died too', () => {
    const dir = makeDir()
    const file = path.join(dir, 'secrets.lock')
    const claim = `${file}.takeover`
    const dead = JSON.stringify({ pid: 4_194_303, startedAt: Date.now(), action: 'killed' })
    fs.writeFileSync(file, dead)
    fs.writeFileSync(claim, '')
    expect('heldBy' in acquireStateLock(dir, 'secrets.lock', 'test')).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe(dead)
    const old = new Date(Date.now() - 60_000)
    fs.utimesSync(claim, old, old)
    expect('heldBy' in acquireStateLock(dir, 'secrets.lock', 'test')).toBe(false)
    expect(fs.existsSync(claim)).toBe(false)
  })

  /** Only Linux reports a birth time; elsewhere this asserts the platform's cautious answer. */
  it('stays held while the program its dead holder started still runs', async () => {
    const dir = makeDir()
    const lock = acquireStateLock(dir, 'backup-copy.lock', 'copy')
    if ('heldBy' in lock)
      throw new Error('the lock must be free')
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    try {
      lock.startedChild(child.pid!, 60_000)
      const file = path.join(dir, 'backup-copy.lock')
      // The holder was killed: only its program is left.
      const orphaned = JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), pid: 2 ** 30 })
      fs.writeFileSync(file, orphaned)
      expect(acquireStateLock(dir, 'backup-copy.lock', 'copy')).toHaveProperty('heldBy')
      const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000)
      const late = acquireStateLock(dir, 'backup-copy.lock', 'copy')
      now.mockRestore()
      expect(late, 'past its time, nobody waits for it').toHaveProperty('release')
      fs.writeFileSync(file, orphaned)
      const gone = new Promise(resolve => child.once('exit', resolve))
      child.kill('SIGKILL')
      await gone
      expect(acquireStateLock(dir, 'backup-copy.lock', 'copy')).toHaveProperty('release')
    }
    finally {
      child.kill('SIGKILL')
    }
  })

  it('does not trust a recycled pid whose birth time differs', () => {
    const dir = makeDir()
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', detached: true })
    child.unref()
    const pid = child.pid!
    try {
      const realBirth = processBirthSync(pid)
      if (realBirth === null) {
        fs.writeFileSync(path.join(dir, 'restore.lock'), `${JSON.stringify({ pid, startedAt: Date.now(), action: 'restore', birthAt: null })}\n`)
        const kept = acquireRestoreLock(dir)
        expect('heldBy' in kept, 'without a birth time a live pid is taken as a live holder').toBe(true)
        return
      }
      fs.writeFileSync(path.join(dir, 'restore.lock'), `${JSON.stringify({ pid, startedAt: Date.now(), action: 'restore', birthAt: realBirth - 3_600_000 })}\n`)
      const taken = acquireRestoreLock(dir)
      expect('heldBy' in taken, 'a recycled pid is not the holder').toBe(false)
      if (!('heldBy' in taken))
        taken.release()
    }
    finally {
      try {
        process.kill(pid, 'SIGKILL')
      }
      catch {}
    }
  })
})
