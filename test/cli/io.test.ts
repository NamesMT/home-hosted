import process from 'node:process'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bold, cyan, dim, green, heading, invocation, isTty, paint, style } from '#src/cli/io'
import { shellQuote } from '#src/helpers/shell'

const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')

afterEach(() => {
  if (original === undefined)
    delete (process.stdout as { isTTY?: boolean }).isTTY
  else
    Object.defineProperty(process.stdout, 'isTTY', original)
  vi.restoreAllMocks()
})

function setTty(value: boolean | undefined): void {
  if (value === undefined)
    delete (process.stdout as { isTTY?: boolean }).isTTY
  else
    Object.defineProperty(process.stdout, 'isTTY', { value, configurable: true, writable: true })
}

describe('cli io', () => {
  it('reads the terminal from stdout, and treats a missing value as no terminal', () => {
    setTty(true)
    expect(isTty()).toBe(true)
    setTty(false)
    expect(isTty()).toBe(false)
    // A pipe leaves the property undefined rather than false.
    setTty(undefined)
    expect(isTty()).toBe(false)
  })

  it('emits an escape sequence only on a terminal', () => {
    setTty(true)
    expect(paint('31', 'boom')).toBe('\x1B[31mboom\x1B[0m')

    setTty(false)
    expect(paint('31', 'boom')).toBe('boom')
    setTty(undefined)
    expect(paint('31', 'boom')).toBe('boom')
  })

  it('wraps every exported colour through that one gate', () => {
    setTty(false)
    for (const [name, fn] of Object.entries({ dim, bold, cyan, green, heading }))
      expect(fn('x'), name).toBe('x')

    setTty(true)
    expect(dim('x')).toBe('\x1B[2mx\x1B[0m')
    expect(bold('x')).toBe('\x1B[1mx\x1B[0m')
    expect(cyan('x')).toBe('\x1B[36mx\x1B[0m')
    expect(green('x')).toBe('\x1B[32mx\x1B[0m')
    expect(heading('x')).toBe('\x1B[1;4mx\x1B[0m')
  })

  it('exposes the three colours a caller injects, and nothing else', () => {
    expect(Object.keys(style).sort()).toEqual(['bold', 'dim', 'green'])
    expect(style.bold).toBe(bold)
    expect(style.dim).toBe(dim)
    expect(style.green).toBe(green)
  })

  it('treats a closed reader as done, and any other write failure as a failure', async () => {
    const { treatClosedReaderAsDone } = await import('#src/cli/io')
    const listeners: Array<(error: NodeJS.ErrnoException) => void> = []
    vi.spyOn(process.stdout, 'on').mockImplementation(((event: string, listener: never) => {
      if (event === 'error')
        listeners.push(listener)
      return process.stdout
    }) as never)
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`)
    }) as never)

    treatClosedReaderAsDone()
    expect(listeners).toHaveLength(1)
    const onError = listeners[0]!

    expect(() => onError(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).toThrow('exit 0')
    expect(exit).toHaveBeenCalledWith(0)

    expect(() => onError(Object.assign(new Error('write ENOSPC'), { code: 'ENOSPC' }))).toThrow('write ENOSPC')
  })

  it('recognises a closed reader however the platform spells it', async () => {
    const { isClosedReaderError } = await import('#src/cli/io')

    // Linux.
    expect(isClosedReaderError(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))).toBe(true)
    // macOS: stdout is a socket there, and a peer that has gone away reads as `ENOTCONN`, not a broken pipe.
    expect(isClosedReaderError(Object.assign(new Error('write ENOTCONN'), { code: 'ENOTCONN' }))).toBe(true)
    expect(isClosedReaderError(Object.assign(new Error('write'), { code: 'ERR_STREAM_DESTROYED' }))).toBe(true)
    expect(isClosedReaderError(Object.assign(new Error('write'), { code: 'ERR_STREAM_WRITE_AFTER_END' }))).toBe(true)
    // A destroyed stream reports no code, only the message.
    expect(isClosedReaderError(new Error('closed'))).toBe(true)
    expect(isClosedReaderError(new Error('write after end'))).toBe(true)

    expect(isClosedReaderError(Object.assign(new Error('write ENOSPC'), { code: 'ENOSPC' }))).toBe(false)
    expect(isClosedReaderError(Object.assign(new Error('read EIO'), { code: 'EIO' }))).toBe(false)
    expect(isClosedReaderError(new Error('something else entirely'))).toBe(false)
    expect(isClosedReaderError(undefined)).toBe(false)
  })

  it('writes one error line to stderr and exits 1', async () => {
    setTty(false)
    const written: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk))
      return true
    })
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`)
    }) as never)

    const { fail } = await import('#src/cli/io')
    expect(() => fail('something broke')).toThrow('exit 1')

    expect(written).toEqual(['error something broke\n'])
    expect(exit).toHaveBeenCalledWith(1)
  })
})

/** Driven through real stdin, not a readline mock: echo suppression is a property of the wiring. */
function feed(value: string): () => void {
  const stdin = process.stdin
  // A fresh PassThrough per call: readline closes the stream it is given.
  const fake = new PassThrough()
  Object.defineProperty(process, 'stdin', { value: fake, configurable: true, writable: true })
  const restore = (): void => {
    Object.defineProperty(process, 'stdin', { value: stdin, configurable: true, writable: true })
  }
  setTimeout(() => fake.write(value), 0)
  return restore
}

function silenceStdout(): () => void {
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  return () => write.mockRestore()
}

describe('cli io — interactive', () => {
  it('resolves a line as typed, without the newline', async () => {
    const { prompt } = await import('#src/cli/io')
    const restoreIn = feed('hello\n')
    const restoreOut = silenceStdout()
    try {
      await expect(prompt('? ')).resolves.toBe('hello')
    }
    finally {
      restoreOut()
      restoreIn()
    }
  })

  it('resolves an empty line for an empty answer', async () => {
    const { prompt } = await import('#src/cli/io')
    const restoreIn = feed('\n')
    const restoreOut = silenceStdout()
    try {
      await expect(prompt('? ')).resolves.toBe('')
    }
    finally {
      restoreOut()
      restoreIn()
    }
  })

  it('reads a hidden answer the same way', async () => {
    const { promptHidden } = await import('#src/cli/io')
    const restoreIn = feed('s3cret\n')
    const restoreOut = silenceStdout()
    try {
      await expect(promptHidden('Password: ')).resolves.toBe('s3cret')
    }
    finally {
      restoreOut()
      restoreIn()
    }
  })

  it('refuses a pasted value of several lines instead of keeping the first', async () => {
    const { promptHidden } = await import('#src/cli/io')
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
      throw new Error(`exit ${code}`)
    }) as never)
    for (const pasted of ['BEGIN KEY\nabc\nEND KEY\n', 'BEGIN KEY\nEND KEY']) {
      const restoreIn = feed(pasted)
      await expect(promptHidden('Key: ', 'use --stdin')).rejects.toThrow('exit 1')
      expect(stderr.mock.calls.join('')).toMatch(/more than one line.*use --stdin/)
      expect(stderr.mock.calls.join('')).not.toContain('KEY')
      stderr.mockClear()
      restoreIn()
    }
  })

  it('keeps a hidden prompt off stdout, which may be a file, and its answer off the screen', async () => {
    const { promptHidden } = await import('#src/cli/io')
    const restoreIn = feed('s3cret\n')
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      await promptHidden('Password: ')
      expect(stdout.mock.calls).toEqual([])
      // Not even for a moment: what is cleared afterwards can stay in the scrollback.
      expect(stderr.mock.calls.join('')).toBe('Password: \n')
    }
    finally {
      stdout.mockRestore()
      stderr.mockRestore()
      restoreIn()
    }
  })

  it('does not accumulate stdin listeners across repeated prompts', async () => {
    // One `data` listener legitimately remains (readline's own, reused), so asserting zero would be wrong.
    const { promptHidden } = await import('#src/cli/io')
    const restoreOut = silenceStdout()
    try {
      const counts: number[] = []
      for (let i = 0; i < 3; i++) {
        const restoreIn = feed(`attempt-${i}\n`)
        await promptHidden('Password: ')
        counts.push(process.stdin.listenerCount('data'))
        restoreIn()
      }
      expect(counts, `listener counts across prompts: ${counts.join(', ')}`).toEqual([1, 1, 1])
    }
    finally {
      restoreOut()
    }
  })
})

describe('cli io — confirm', () => {
  async function answer(value: string, fallback: boolean): Promise<boolean> {
    const { confirm } = await import('#src/cli/io')
    const restoreIn = feed(`${value}\n`)
    const restoreOut = silenceStdout()
    try {
      return await confirm('Proceed?', fallback)
    }
    finally {
      restoreOut()
      restoreIn()
    }
  }

  it('takes an empty answer as the default, either way round', async () => {
    expect(await answer('', true)).toBe(true)
    expect(await answer('', false)).toBe(false)
  })

  it('accepts y and yes in any case, and trims', async () => {
    for (const value of ['y', 'Y', 'yes', 'YES', 'Yes', '  y  '])
      expect(await answer(value, false), value).toBe(true)
  })

  it('treats anything else as no, including a word that merely starts with y', async () => {
    for (const value of ['n', 'no', 'N', 'nope', 'yep', 'true', '1'])
      expect(await answer(value, true), value).toBe(false)
  })

  it('shows the default in the question it asks', async () => {
    const { confirm } = await import('#src/cli/io')
    const written: string[] = []
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk))
      return true
    })
    try {
      // A fresh stdin per call: readline closes the stream it is handed, so a second prompt would wait forever.
      const first = feed('\n')
      await confirm('Install now?', true)
      first()
      expect(written.join('')).toContain('[Y/n]')

      written.length = 0
      const second = feed('\n')
      await confirm('Install now?', false)
      second()
      expect(written.join('')).toContain('[y/N]')
    }
    finally {
      write.mockRestore()
    }
  })
})

describe('cli io — input that ends before an answer', () => {
  /** Ctrl-D at a prompt, or a pipe with nothing left in it. */
  async function atEnd<T>(ask: () => Promise<T>, typed = ''): Promise<{ value: T | string, stderr: string }> {
    const restoreIn = feed(typed)
    setTimeout((stdin: PassThrough) => stdin.end(), 0, process.stdin as unknown as PassThrough)
    const restoreOut = silenceStdout()
    let stderr = ''
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      stderr += String(chunk)
      return true
    })
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`)
    }) as never)
    const hung = new Promise<string>(resolve => setTimeout(resolve, 2_000, 'never answered'))
    try {
      return { value: await Promise.race([ask(), hung]).catch((error: Error) => error.message), stderr }
    }
    finally {
      restoreOut()
      restoreIn()
    }
  }

  it('refuses a question that needs an answer, hidden or not', async () => {
    const { prompt, promptHidden } = await import('#src/cli/io')
    for (const ask of [prompt, promptHidden]) {
      const { value, stderr } = await atEnd(() => ask('Name? '))
      expect(value, ask.name).toBe('exit 1')
      expect(stderr, ask.name).toContain('no answer')
    }
  })

  it('takes it as no for a yes/no question, whatever the default', async () => {
    const { agreed, confirm } = await import('#src/cli/io')
    expect((await atEnd(() => agreed('Remove it?'))).value).toBe(false)
    expect((await atEnd(() => confirm('Install now?', true))).value).toBe(false)
  })

  it('still takes a last line with no newline', async () => {
    const { prompt } = await import('#src/cli/io')
    expect((await atEnd(() => prompt('Name? '), 'web')).value).toBe('web')
  })
})

describe('cli io — delay', () => {
  it('waits, and resolves to undefined', async () => {
    const { delay } = await import('#src/cli/io')
    const started = Date.now()
    await expect(delay(30)).resolves.toBeUndefined()
    expect(Date.now() - started).toBeGreaterThanOrEqual(25)
  })
})

describe('invocation', () => {
  const originalArgv = process.argv[1]
  const originalOverride = process.env.HHOSTED_INVOCATION
  const originalHome = process.env.HHOSTED_HOME
  const originalProject = process.env.HHOSTED_PROJECT

  /** Clears the per-file `HHOSTED_HOME`, so "the bare command" is the assertion rather than an accident. */
  beforeEach(() => {
    delete process.env.HHOSTED_HOME
    delete process.env.HHOSTED_PROJECT
  })

  afterEach(() => {
    process.argv[1] = originalArgv as string
    if (originalOverride === undefined)
      delete process.env.HHOSTED_INVOCATION
    else
      process.env.HHOSTED_INVOCATION = originalOverride
    if (originalHome === undefined)
      delete process.env.HHOSTED_HOME
    else
      process.env.HHOSTED_HOME = originalHome
    if (originalProject === undefined)
      delete process.env.HHOSTED_PROJECT
    else
      process.env.HHOSTED_PROJECT = originalProject
  })

  it('carries both state flags, each quoted, so a pasted hint reaches the same state', () => {
    process.argv[1] = '/home/u/.npm/_npx/abc123/node_modules/.bin/home-hosted'
    process.env.HHOSTED_HOME = '/tmp/a b'
    process.env.HHOSTED_PROJECT = '/tmp/c d'
    expect(invocation()).toBe(`npx home-hosted --home ${shellQuote('/tmp/a b')} --project ${shellQuote('/tmp/c d')}`)
  })

  it('names `npx` when the entry is a package-manager cache', () => {
    process.argv[1] = '/home/u/.npm/_npx/abc123/node_modules/.bin/home-hosted'
    expect(invocation()).toBe('npx home-hosted')

    process.argv[1] = '/home/u/.local/share/pnpm/dlx/abc/node_modules/home-hosted/bin/home-hosted.mjs'
    expect(invocation()).toBe('npx home-hosted')
  })

  it('names the source checkout when run from the repo', () => {
    process.argv[1] = '/home/mt/mine/home-hosted/src/cli.ts'
    expect(invocation()).toBe('pnpm exec tsx src/cli.ts')
  })

  it('names the bin itself for an installed copy', () => {
    process.argv[1] = '/usr/local/bin/home-hosted'
    expect(invocation()).toBe('home-hosted')
  })

  it('lets a wrapper override it', () => {
    process.env.HHOSTED_INVOCATION = 'hh'
    expect(invocation()).toBe('hh')
  })

  it('carries the state directory it was given, quoted for the shell', () => {
    process.argv[1] = '/home/mt/mine/home-hosted/src/cli.ts'
    process.env.HHOSTED_HOME = '/home/mt/mine/home-hosted/.dev-state'
    if (process.platform === 'win32')
      expect(invocation()).toBe('pnpm exec tsx src/cli.ts --home "/home/mt/mine/home-hosted/.dev-state"')
    else
      expect(invocation()).toBe('pnpm exec tsx src/cli.ts --home \'/home/mt/mine/home-hosted/.dev-state\'')

    delete process.env.HHOSTED_HOME
    expect(invocation()).toBe('pnpm exec tsx src/cli.ts')
  })

  it('quotes a directory a shell would otherwise split', () => {
    process.argv[1] = '/usr/local/bin/home-hosted'
    process.env.HHOSTED_HOME = '/srv/my state'
    if (process.platform !== 'win32')
      expect(invocation()).toBe('home-hosted --home \'/srv/my state\'')
  })
})
