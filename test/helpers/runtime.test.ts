import { afterEach, describe, expect, it, vi } from 'vitest'
import { cliLaunch, NANNY_COMMAND, nannyLaunch, runtimeArgs } from '#src/helpers/runtime'

const originalExecArgv = process.execArgv

afterEach(() => {
  process.execArgv = originalExecArgv
})

describe('runtimeArgs', () => {
  it('resolves a tsx loader to a real path, because a child does not share this cwd', () => {
    process.execArgv = ['--import', 'tsx']
    const args = runtimeArgs()

    expect(args[0]).toBe('--import')
    expect(args[1]).not.toBe('tsx')
    expect(args[1]).toMatch(/tsx/)
  })

  it('resolves the --import=tsx spelling too', () => {
    process.execArgv = ['--import=tsx', '--enable-source-maps']
    const [loader, other] = runtimeArgs()

    expect(loader).toMatch(/^--import=.+tsx/)
    expect(other).toBe('--enable-source-maps')
  })

  it('leaves an unrelated runtime alone', () => {
    process.execArgv = ['--no-warnings', '--experimental-vm-modules']
    expect(runtimeArgs()).toEqual(['--no-warnings', '--experimental-vm-modules'])
  })

  it('is empty for a plain node invocation', () => {
    process.execArgv = []
    expect(runtimeArgs()).toEqual([])
  })

  it('produces the same loader path every time', () => {
    process.execArgv = ['tsx']
    // Asserted against the shape: `f(x) === f(x)` also held for a function returning the bare `tsx`.
    const first = runtimeArgs()
    expect(first).toHaveLength(1)
    expect(first[0]).toMatch(/tsx/)
    expect(first[0]).not.toBe('tsx')
    expect(runtimeArgs()).toEqual(first)
  })
})

describe('nannyLaunch', () => {
  it('names the hidden command and passes both files explicitly', () => {
    process.execArgv = []
    expect(nannyLaunch('/pkg/src/cli.ts', 'web', '/state/web.spec.json', '/state/web.json').args).toEqual([
      '/pkg/src/cli.ts',
      '__nanny',
      '--id',
      'web',
      '--spec',
      '/state/web.spec.json',
      '--state',
      '/state/web.json',
    ])
  })

  it('carries this runtime in front, so tsx works for the nanny too', () => {
    process.execArgv = ['--import', 'tsx']
    const argv = nannyLaunch('/pkg/src/cli.ts', 'web', 's', 't').args
    expect(argv[0]).toBe('--import')
    expect(argv[1]).toMatch(/tsx/)
    expect(argv[2]).toBe('/pkg/src/cli.ts')
  })

  it('matches the constant the identity check reads back', () => {
    process.execArgv = []
    expect(NANNY_COMMAND).toBe('__nanny')
    expect(nannyLaunch('entry', 'id', 'spec', 'state').args).toContain(NANNY_COMMAND)
  })
})

describe('relaunching the current CLI', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the runtime, loader arguments and literal paths for script launches', () => {
    process.execArgv = ['--enable-source-maps']
    const entry = '/my project/cli.js'
    expect(cliLaunch(entry, ['up', '--foreground'])).toEqual({
      command: process.execPath,
      args: ['--enable-source-maps', entry, 'up', '--foreground'],
    })
  })

  it('keeps the entry for uncompiled Bun', () => {
    vi.stubGlobal('Bun', { isStandaloneExecutable: false })
    process.execArgv = ['--smol']
    expect(cliLaunch('/app/cli.ts', ['up']).args).toEqual(['--smol', '/app/cli.ts', 'up'])
  })

  it('runs a standalone executable directly for both panel and nanny', () => {
    vi.stubGlobal('Bun', { isStandaloneExecutable: true })
    process.execArgv = ['--smol']
    const entry = '/$bunfs/root/hh'
    expect(cliLaunch(entry, ['up'])).toEqual({ command: process.execPath, args: ['up'] })
    expect(nannyLaunch(entry, 'web', 'a b', 'state').args).toEqual([
      '__nanny',
      '--id',
      'web',
      '--spec',
      'a b',
      '--state',
      'state',
    ])
  })
})
