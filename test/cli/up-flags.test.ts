import { describe, expect, it, vi } from 'vitest'
import { alreadyRunningConflict, toUpFlags } from '#src/cli/up'

describe('up --port', () => {
  const port = (raw: string): number | undefined => {
    // `fail()` ends the process; intercept it so the assertion can read the refusal.
    const spy = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('refused') }) as never)
    try {
      return toUpFlags({ port: raw } as never).port
    }
    finally {
      spy.mockRestore()
    }
  }

  it('refuses a partly numeric port instead of reading its prefix', () => {
    for (const raw of ['1e3', '8000x', '0x1F90', '80.5', 'abc', '-1', '', '65536'])
      expect(() => port(raw), `--port ${raw} was accepted`).toThrow()
  })

  it('accepts a real port, including the boundaries and surrounding space', () => {
    expect(port('8080')).toBe(8080)
    expect(port('  8080  ')).toBe(8080)
    expect(port('1')).toBe(1)
    expect(port('65535')).toBe(65535)
  })

  it('leaves the port unset when the flag is absent', () => {
    expect(toUpFlags({} as never).port).toBeUndefined()
  })
})

describe('up on a running panel', () => {
  const runtime = { url: 'http://127.0.0.1:3999', port: 3999, bindHost: '127.0.0.1' }
  const flags = { autostart: true, open: false, foreground: false, printConfig: false } as const

  it('says nothing when the flags agree with the live panel', () => {
    expect(alreadyRunningConflict({ ...flags }, runtime)).toBeNull()
    expect(alreadyRunningConflict({ ...flags, port: 3999 }, runtime)).toBeNull()
    expect(alreadyRunningConflict({ ...flags, autostart: false }, runtime)).toBeNull()
  })

  /** The record stores the bound address, so a `--host lan` panel reads `bindHost: '0.0.0.0'`; compare binds, not text. */
  it('lets a --host through when it names the bind the panel already has', () => {
    const onLan = { url: 'http://192.168.1.201:3999', port: 3999, bindHost: '0.0.0.0' }

    expect(alreadyRunningConflict({ ...flags, host: 'lan' }, onLan)).toBeNull()
    expect(alreadyRunningConflict({ ...flags, host: '0.0.0.0' }, onLan)).toBeNull()
    expect(alreadyRunningConflict({ ...flags, host: 'local' }, onLan)).toContain('--host local was not honoured')

    expect(alreadyRunningConflict({ ...flags, host: 'local' }, runtime)).toBeNull()
    expect(alreadyRunningConflict({ ...flags, host: '127.0.0.1' }, runtime)).toBeNull()
  })

  it('names a flag the live panel contradicts, and what to do about it', () => {
    for (const [asked, expected] of [
      [{ port: 4800 }, '--port 4800 was not honoured'],
      [{ host: 'lan' }, '--host lan was not honoured'],
      [{ open: true }, '--open was not honoured'],
    ] as const) {
      const sentence = alreadyRunningConflict({ ...flags, ...asked }, runtime)
      expect(sentence, `${JSON.stringify(asked)} must be refused`).not.toBeNull()
      expect(sentence).toContain(expected)
      expect(sentence).toContain(runtime.url)
    }
  })

  it('pluralises several dropped flags, and lists each one', () => {
    const sentence = alreadyRunningConflict({ ...flags, port: 4800, host: 'lan', open: true }, runtime)
    expect(sentence).toContain('--port 4800 and --host lan and --open were not honoured')
  })

  it('hands back the restart that carries the flags', () => {
    expect(alreadyRunningConflict({ ...flags, host: 'lan' }, runtime)).toMatch(/`[^`]*restart --host lan` to move it/)
    expect(alreadyRunningConflict({ ...flags, port: 4800, host: 'lan' }, runtime)).toMatch(/`[^`]*restart --port 4800 --host lan` to move it/)
  })

  it('does not invent a conflict for a flag it cannot see', () => {
    // `--no-autostart` concerns a boot this command is not performing; refusing it would break a retry loop.
    expect(alreadyRunningConflict({ ...flags, autostart: false }, runtime)).toBeNull()
  })
})
