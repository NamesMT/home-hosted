import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { describeNannyExit, describeSpawnError } from '#src/providers/nanny'

describe('describing a child exit', () => {
  it('names the signal when the process was signalled', () => {
    expect(describeNannyExit({ code: null, signal: 'SIGKILL' } as never)).toBe('signal SIGKILL')
    expect(describeNannyExit({ code: null, signal: 'SIGTERM' } as never)).toBe('signal SIGTERM')
  })

  it('leaves an ordinary code alone', () => {
    expect(describeNannyExit({ code: 0, signal: null } as never)).toBe('code 0')
    expect(describeNannyExit({ code: 1, signal: null } as never)).toBe('code 1')
    expect(describeNannyExit({ code: 200, signal: null } as never)).toBe('code 200')
  })

  it('explains the shell codes that have a firm meaning', () => {
    expect(describeNannyExit({ code: 126, signal: null } as never)).toContain('not executable')
    expect(describeNannyExit({ code: 127, signal: null } as never)).toContain('not found')
  })

  it('hints at the likely signal for 128+N, without asserting it', () => {
    expect(describeNannyExit({ code: 137, signal: null } as never)).toContain('SIGKILL')
    expect(describeNannyExit({ code: 137, signal: null } as never)).toContain('memory')
    const term = describeNannyExit({ code: 143, signal: null } as never)
    expect(term).toContain('SIGTERM')
    expect(term).toContain('if the shell reported')
  })
})

describe('describeSpawnError', () => {
  const enoent = Object.assign(new Error('spawn java -jar server.jar ENOENT'), { code: 'ENOENT' })

  it('names a bare command as a missing program, not a missing file', () => {
    const message = describeSpawnError(enoent as NodeJS.ErrnoException, 'java')
    expect(message).toContain('`java`')
    expect(message).toContain('not found')
    expect(message).toContain('PATH')
    expect(message).not.toContain('ENOENT')
  })

  it('points at the path when the command names one', () => {
    const missing = Object.assign(new Error('spawn /opt/app/server ENOENT'), { code: 'ENOENT' })
    const message = describeSpawnError(missing as NodeJS.ErrnoException, '/opt/app/server')
    expect(message).toContain('/opt/app/server')
    expect(message).toContain('does not exist')
  })

  it('treats a permission failure as its own, actionable case', () => {
    const denied = Object.assign(new Error('spawn ./run.sh EACCES'), { code: 'EACCES' })
    const message = describeSpawnError(denied as NodeJS.ErrnoException, './run.sh')
    expect(message).toContain('not executable')
    // Only on a platform that has the command: the sentence below is what a Windows reader gets.
    if (process.platform !== 'win32')
      expect(message).toContain('chmod')
  })

  /** process.platform is read at call time, so the win32 branch runs on any runner. */
  describe('the permission message on Windows', () => {
    const saved = process.platform

    afterEach(() => {
      Object.defineProperty(process, 'platform', { value: saved, configurable: true })
    })

    it('names no POSIX command, and keeps the actionable half', () => {
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
      const denied = Object.assign(new Error('spawn C:\\app\\run.cmd EACCES'), { code: 'EACCES' })
      const message = describeSpawnError(denied as NodeJS.ErrnoException, 'C:\\app\\run.cmd')
      expect(message).not.toContain('chmod')
      expect(message).toContain('C:\\app\\run.cmd')
      expect(message).toMatch(/permission/i)
    })
  })

  it('falls back to the original message for anything else', () => {
    const other = Object.assign(new Error('spawn EMFILE'), { code: 'EMFILE' })
    const message = describeSpawnError(other as NodeJS.ErrnoException, 'node')
    expect(message).toContain('EMFILE')
    expect(message).toContain('node')
  })

  describe('a spawn failure whose real cause is the working directory', () => {
    const enoent = () => Object.assign(new Error('spawn node ENOENT'), { code: 'ENOENT' }) as NodeJS.ErrnoException

    it('names the missing directory instead of the program', () => {
      const message = describeSpawnError(enoent(), 'node', '/tmp/hh-no-such-dir-here/apps/web')
      expect(message).toContain('/tmp/hh-no-such-dir-here/apps/web')
      expect(message).toContain('does not exist')
      expect(message).not.toContain('PATH')
      expect(message).not.toContain('is it installed')
    })

    it('says where a relative path came from, because that is the fix', () => {
      const message = describeSpawnError(enoent(), 'node', '/tmp/hh-no-such-dir-here/apps/web')
      expect(message).toMatch(/started from/)
    })

    it('names a path that exists but is not a directory', () => {
      const message = describeSpawnError(enoent(), 'node', fileURLToPath(import.meta.url))
      expect(message).toContain('is not a directory')
    })

    it('still blames the program when the directory is fine', () => {
      const message = describeSpawnError(enoent(), 'node', process.cwd())
      expect(message).toContain('not found')
      expect(message).toContain('PATH')
    })

    it('leaves a non-ENOENT failure alone, whatever the directory', () => {
      const denied = Object.assign(new Error('spawn ./run.sh EACCES'), { code: 'EACCES' }) as NodeJS.ErrnoException
      const message = describeSpawnError(denied, './run.sh', '/tmp/hh-no-such-dir-here')
      expect(message).toContain('not executable')
    })
  })

  describe('a whole command line pasted into Command', () => {
    const enoentFor = (command: string): NodeJS.ErrnoException =>
      Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' }) as NodeJS.ErrnoException

    it('names the field to split instead of blaming the program', () => {
      // `node` is on PATH wherever this suite runs, so the two halves are genuinely distinguishable.
      const message = describeSpawnError(enoentFor('node server.js'), 'node server.js')
      expect(message).toContain('command line')
      expect(message).toContain('`args`')
      expect(message).not.toContain('is it installed')
      expect(message).not.toContain('PATH')
    })

    it('keeps a missing program reading as a missing program', () => {
      const message = describeSpawnError(enoentFor('definitely-not-a-real-program --flag'), 'definitely-not-a-real-program --flag')
      expect(message).toContain('not found')
      expect(message).toContain('PATH')
      expect(message).not.toContain('command line')
    })

    it('never splits a path that legitimately holds a space', () => {
      const pathCommand = '/opt/my app/server'
      const message = describeSpawnError(enoentFor(pathCommand), pathCommand)
      expect(message).toContain('does not exist')
      expect(message).not.toContain('command line')
    })

    it('does not claim it for a single word', () => {
      const message = describeSpawnError(enoentFor('node'), 'node')
      expect(message).toContain('not found')
      expect(message).not.toContain('command line')
    })
  })
})

describe('the pasted-command-line message names real fields', () => {
  const enoentFor = (command: string): NodeJS.ErrnoException =>
    Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' }) as NodeJS.ErrnoException

  it('names `command` and `args`, the keys the config actually has', () => {
    const message = describeSpawnError(enoentFor('node server.js'), 'node server.js')
    expect(message).toContain('`command`')
    expect(message).toContain('`args`')
    expect(message).not.toContain('`Command`')
    expect(message).not.toContain('`Arguments`')
  })
})
