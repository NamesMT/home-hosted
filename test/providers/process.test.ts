import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { needsShell, resolveCommand, resolveCwd } from '#src/providers/process'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
})

/** The Windows cases write exact layouts with this, not npmBinDirWith: several describe a dir lacking the .cmd. */
function binDirWith(...commands: string[]): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-bin-'))
  dirs.push(root)
  fs.mkdirSync(path.join(root, 'node_modules', '.bin'), { recursive: true })
  for (const command of commands)
    fs.writeFileSync(path.join(root, 'node_modules', '.bin', command), '')
  return root
}

/** `binDirWith`, holding what npm installs for each bare name on *this* platform. */
function npmBinDirWith(...commands: string[]): string {
  return binDirWith(...commands.flatMap((command) => {
    if (process.platform !== 'win32' || path.extname(command) !== '')
      return [command]
    return [command, `${command}.cmd`]
  }))
}

describe('resolveCommand', () => {
  it('leaves a path alone, so an absolute or relative command is not searched', () => {
    expect(resolveCommand('/usr/bin/node')).toBe('/usr/bin/node')
    expect(resolveCommand('./local.sh')).toBe('./local.sh')
    expect(resolveCommand('bin\\thing.exe')).toBe('bin\\thing.exe')
  })

  /** The file a resolved dependency actually starts: the bare shim on POSIX, the `.cmd` on Windows. */
  function resolvedName(): string {
    return process.platform === 'win32' ? 'mytool.cmd' : 'mytool'
  }

  it('finds a project dependency in node_modules/.bin', () => {
    const project = npmBinDirWith('mytool')
    expect(resolveCommand('mytool', project)).toBe(path.join(project, 'node_modules', '.bin', resolvedName()))
  })

  it('searches the entry directory before the project, in the order given', () => {
    const entry = npmBinDirWith('mytool')
    const project = npmBinDirWith('mytool')
    expect(resolveCommand('mytool', entry, project)).toBe(path.join(entry, 'node_modules', '.bin', resolvedName()))
    expect(resolveCommand('mytool', project, entry)).toBe(path.join(project, 'node_modules', '.bin', resolvedName()))
  })

  it('returns the command unchanged when nothing has it, so PATH still decides', () => {
    expect(resolveCommand('definitely-not-installed-xyz', binDirWith('other'))).toBe('definitely-not-installed-xyz')
  })
})

/** process.platform is read at call time, so the win32 branch runs on any runner. */
describe('resolveCommand on Windows', () => {
  const saved = process.platform

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: saved, configurable: true })
  })

  function asWindows(): void {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  }

  it('prefers the .cmd over the POSIX script npm also writes under the bare name', () => {
    asWindows()
    const project = binDirWith('mytool', 'mytool.cmd')
    expect(resolveCommand('mytool', project)).toBe(path.join(project, 'node_modules', '.bin', 'mytool.cmd'))
  })

  it('prefers a native .exe over every script shim', () => {
    asWindows()
    const project = binDirWith('mytool', 'mytool.cmd', 'mytool.exe')
    expect(resolveCommand('mytool', project)).toBe(path.join(project, 'node_modules', '.bin', 'mytool.exe'))
  })

  it('falls through to .bat when that is the only Windows executable present', () => {
    asWindows()
    const project = binDirWith('mytool', 'mytool.bat')
    expect(resolveCommand('mytool', project)).toBe(path.join(project, 'node_modules', '.bin', 'mytool.bat'))
  })

  it('never resolves to the extension-less POSIX script, even as a last resort', () => {
    asWindows()
    const project = binDirWith('mytool')
    expect(resolveCommand('mytool', project)).toBe('mytool')
  })

  it('names the .cmd a bare command resolves to on PATH, so it is spawned through a shell', () => {
    asWindows()
    const savedPath = process.env.PATH
    const savedExt = process.env.PATHEXT
    try {
      const bin = binDirWith()
      const onPath = path.join(bin, 'node_modules', '.bin')
      fs.writeFileSync(path.join(onPath, 'pnpm.cmd'), '')
      fs.writeFileSync(path.join(onPath, 'node.exe'), '')
      process.env.PATH = onPath
      process.env.PATHEXT = '.COM;.EXE;.BAT;.CMD'
      expect(resolveCommand('pnpm')).toBe('pnpm.cmd')
      expect(needsShell(resolveCommand('pnpm'))).toBe(true)
      expect(resolveCommand('node')).toBe('node')
      expect(resolveCommand('absent-xyz')).toBe('absent-xyz')
    }
    finally {
      process.env.PATH = savedPath
      if (savedExt === undefined)
        delete process.env.PATHEXT
      else
        process.env.PATHEXT = savedExt
    }
  })

  it('searches an explicitly named shim literally, without trying other extensions', () => {
    asWindows()
    const project = binDirWith('mytool.cmd', 'mytool.exe')
    expect(resolveCommand('mytool.cmd', project)).toBe(path.join(project, 'node_modules', '.bin', 'mytool.cmd'))
  })
})

describe('resolveCwd', () => {
  it('resolves a relative entry path against the project, and keeps an absolute one', () => {
    expect(resolveCwd('sub', '/base')).toBe(path.resolve('/base', 'sub'))
    expect(resolveCwd('/abs', '/base')).toBe(path.resolve('/abs'))
    expect(resolveCwd('../x', '/base/sub')).toBe(path.resolve('/base/x'))
  })
})
