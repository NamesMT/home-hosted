import cp from 'node:child_process'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { forgetWslPaths, isWsl, LHM_RELEASE, LHM_SUBDIR, lhmDirectoryWindows, lhmInstalled, tempCommandFor, toGuestPath, windowsScriptPath, wslScriptPath, wslTemperatureStatus } from '#src/providers/wsl-temperature'

/** These resolve the real %ProgramData% path (powershell.exe mocked), so they set aside the setup's stand-in. */
const standIn = process.env.HHOSTED_TEST_PROGRAMDATA
beforeAll(() => {
  delete process.env.HHOSTED_TEST_PROGRAMDATA
})
afterAll(() => {
  process.env.HHOSTED_TEST_PROGRAMDATA = standIn
})

/** Decided once: a guest is a guest for the whole file. */
const onWsl = isWsl()

describe('the WSL temperature bridge', () => {
  it('translates a /mnt path to the Windows path powershell.exe needs', () => {
    expect(windowsScriptPath('/mnt/c/Tools/home-hosted/cpu-temp.ps1')).toBe('C:\\Tools\\home-hosted\\cpu-temp.ps1')
    expect(windowsScriptPath('/mnt/d/work/x.ps1')).toBe('D:\\work\\x.ps1')
  })

  it('leaves an untranslatable path alone rather than inventing a drive', () => {
    expect(windowsScriptPath('/tmp/x.ps1')).toBe('/tmp/x.ps1')
    expect(windowsScriptPath('/home/me/.hh/cpu-temp.ps1')).toBe('/home/me/.hh/cpu-temp.ps1')
  })

  it('builds the command from the translated path', () => {
    expect(tempCommandFor('/mnt/c/Tools/home-hosted/cpu-temp.ps1')).toBe(
      'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\\Tools\\home-hosted\\cpu-temp.ps1"',
    )
  })

  /** The Windows side is mocked: a real powershell.exe is unreachable from most guests and CI. */
  it.runIf(onWsl)('writes the helper under /mnt/c on a WSL guest', () => {
    forgetWslPaths()
    vi.spyOn(cp, 'execFileSync').mockImplementation((() => 'C:\\ProgramData') as never)
    try {
      const target = wslScriptPath()
      expect(target, 'a readable %ProgramData% must yield a path').not.toBeNull()
      expect(target!.startsWith('/mnt/')).toBe(true)
    }
    finally {
      vi.restoreAllMocks()
      forgetWslPaths()
    }
  })

  it.runIf(!onWsl)('answers null where there is no Windows drive to write to', () => {
    expect(wslScriptPath()).toBeNull()
  })
})

describe('setup probes before it saves', () => {
  it('writes the command only after the helper answered', () => {
    const source = readFileSync(new URL('../../src/api/wsl-temperature.ts', import.meta.url), 'utf8')
    const post = source.slice(source.indexOf('.post('), source.indexOf('.delete('))
    const probeAt = post.indexOf('probeWslTemperature')
    const saveAt = post.indexOf('updateHost')
    expect(probeAt, 'the POST route must probe').toBeGreaterThan(-1)
    expect(saveAt, 'the POST route must save').toBeGreaterThan(-1)
    expect(probeAt, 'probing must come before saving, or a broken setup reads as configured').toBeLessThan(saveAt)
  })

  it('the CLI does the same', () => {
    const source = readFileSync(new URL('../../src/cli/setup-temp.ts', import.meta.url), 'utf8')
    const wsl = source.slice(source.indexOf('source === \'wsl\''))
    expect(wsl.indexOf('probeWslTemperature'), 'the CLI must probe').toBeGreaterThan(-1)
    expect(wsl.indexOf('updateHost'), 'the CLI must save').toBeGreaterThan(-1)
    expect(wsl.indexOf('probeWslTemperature'), 'a broken setup must not reach the config').toBeLessThan(wsl.indexOf('updateHost'))
  })
})

describe('the LibreHardwareMonitor install', () => {
  it('pins a version and a sha256, not just a URL', () => {
    // The URL redirects to a third-party CDN; the digest is what makes a swapped asset fail closed.
    expect(LHM_RELEASE.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(LHM_RELEASE.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(LHM_RELEASE.url).toContain(LHM_RELEASE.version)
    expect(LHM_RELEASE.asset).toBe('LibreHardwareMonitor.zip')
  })

  it('installs under ProgramData, never at the drive root or in a per-user directory', () => {
    // The directory is read from the environment, so this asserts the *shape*: one `home-hosted`
    // segment under ProgramData. Asserting the absolute path would pin this machine's drive.
    expect(LHM_SUBDIR.startsWith('home-hosted')).toBe(true)
    expect(LHM_SUBDIR).not.toMatch(/^[A-Z]:/i)
  })

  it('locates the library in exactly one place', () => {
    const source = readFileSync(new URL('../../src/providers/wsl-temperature.ts', import.meta.url), 'utf8')
    const hardcoded = /['"]\/mnt['"]\s*,\s*['"]c['"]\s*,\s*['"]Tools['"]/.test(source)
    expect(hardcoded, 'no call site may rebuild the install path by hand').toBe(false)
    expect(source).toMatch(/const libraryPresent = lhmInstalled\(\)/)
  })

  it('translates a Windows path to one this process can read', () => {
    expect(toGuestPath('C:\\ProgramData\\home-hosted\\LibreHardwareMonitor')).toBe('/mnt/c/ProgramData/home-hosted/LibreHardwareMonitor')
    // Compared as a string, not via path: path.join used the host separator and broke only on Windows.
    expect(toGuestPath('C:\\x')!.includes('\\')).toBe(false)
    expect(toGuestPath('C:\\x')!.startsWith('/mnt/')).toBe(true)
    expect(toGuestPath('D:\\ProgramData\\x')).toBe('/mnt/d/ProgramData/x')
    expect(toGuestPath('\\\\server\\share\\x')).toBeNull()
  })
})

/** The spawn counter is the seam: a syscall cannot be timed reliably, but a spawn count is exact. */
describe('the Windows path is read once, not per request', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    forgetWslPaths()
  })

  /** Counts `execFileSync` calls and answers the fake Windows side. */
  function installWindows(programData: string | null): { calls: () => number } {
    let calls = 0
    vi.spyOn(cp, 'execFileSync').mockImplementation((() => {
      calls += 1
      if (programData === null)
        throw new Error('powershell.exe is not available')
      return programData
    }) as never)
    return { calls: () => calls }
  }

  it('reads %ProgramData% once however many times the status is asked for', () => {
    forgetWslPaths()
    const windows = installWindows('C:\\ProgramData')

    for (let index = 0; index < 20; index++)
      wslTemperatureStatus(wslScriptPath(), '')

    expect(windows.calls()).toBe(1)
    if (onWsl)
      expect(wslScriptPath()).toBe('/mnt/c/ProgramData/home-hosted/cpu-temp.ps1')
  })

  it('keeps the answer `lhmInstalled` shares, so a status read spawns nothing at all', () => {
    forgetWslPaths()
    const windows = installWindows('D:\\ProgramData')

    const first = wslTemperatureStatus(wslScriptPath(), '')
    const callsAfterFirst = windows.calls()

    wslTemperatureStatus(wslScriptPath(), '')
    lhmInstalled()
    lhmDirectoryWindows()

    expect(windows.calls()).toBe(callsAfterFirst)
    if (onWsl)
      expect(wslScriptPath()).toBe('/mnt/d/ProgramData/home-hosted/cpu-temp.ps1')
    expect(first.supported).toBe(onWsl)
  })

  it('does not cache a failed read, so one interop hiccup is not permanent', () => {
    forgetWslPaths()
    // A first failure: `powershell.exe` was not on PATH for this process.
    let calls = 0
    vi.spyOn(cp, 'execFileSync').mockImplementation((() => {
      calls += 1
      if (calls === 1)
        throw new Error('spawnSync powershell.exe ENOENT')
      return 'C:\\ProgramData'
    }) as never)

    expect(lhmDirectoryWindows()).toBeNull()
    expect(lhmDirectoryWindows()).toBe('C:\\ProgramData\\home-hosted\\LibreHardwareMonitor')
    expect(calls).toBe(2)
  })

  it('reports no library when the Windows side cannot be reached', () => {
    forgetWslPaths()
    installWindows(null)
    expect(lhmDirectoryWindows()).toBeNull()
    expect(lhmInstalled()).toBe(false)
  })
})

/** An `execFile` that fails with `code`, the way a non-zero exit reaches a promisified caller. */
function execFileFailing(code: number) {
  return (...args: unknown[]) => {
    const callback = args[args.length - 1] as (error: unknown, out: unknown) => void
    queueMicrotask(() => callback(Object.assign(new Error(`exit ${code}`), { code }), { stdout: '', stderr: '' }))
    return undefined
  }
}

function execFilePrinting(stdout: string) {
  return (...args: unknown[]) => {
    const callback = args[args.length - 1] as (error: unknown, out: unknown) => void
    queueMicrotask(() => callback(null, { stdout, stderr: '' }))
    return undefined
  }
}

describe('a helper that ran but read nothing', () => {
  afterEach(() => {
    vi.doUnmock('node:child_process')
    vi.resetModules()
  })

  it('names the administrator requirement when the helper exits 3', async () => {
    vi.doMock('node:child_process', async (importOriginal) => {
      const actual = await importOriginal<typeof cp>()
      return {
        ...actual,
        default: { ...actual, execFile: execFileFailing(3) },
        execFile: execFileFailing(3),
      }
    })
    vi.resetModules()
    const { probeWslTemperature, PRIVILEGE_HINT } = await import('#src/providers/wsl-temperature')

    const answer = await probeWslTemperature('powershell.exe -File x.ps1', 5000)
    expect(answer.celsius).toBeNull()
    expect(answer.error, 'the message must name the cause, not the symptom').toContain('administrator rights')
    expect(answer.error).toBe(PRIVILEGE_HINT)
  })

  it('still reports a plain bad number as a bad number', async () => {
    vi.doMock('node:child_process', async (importOriginal) => {
      const actual = await importOriginal<typeof cp>()
      const execFile = execFilePrinting('999\n')
      return { ...actual, default: { ...actual, execFile }, execFile }
    })
    vi.resetModules()
    const { probeWslTemperature } = await import('#src/providers/wsl-temperature')

    const answer = await probeWslTemperature('powershell.exe -File x.ps1', 5000)
    expect(answer.celsius).toBeNull()
    expect(answer.error).toContain('999')
    expect(answer.error, 'a nonsense number is not a privilege problem').not.toContain('administrator')
  })

  it('carries the privilege check in the generated helper', () => {
    const source = readFileSync(new URL('../../src/providers/wsl-temperature.ts', import.meta.url), 'utf8')
    expect(source, 'a matched-but-zero sensor must be distinguishable from no sensor').toContain('exit 3')
    expect(source).toContain('exit 2')
  })
})

describe('removing the helper', () => {
  it('says true when the file is really gone, and for a path that never existed', async () => {
    const { removeWslTemperatureScript } = await import('#src/providers/wsl-temperature')
    expect(removeWslTemperatureScript(null), 'nothing to remove is the outcome asked for').toBe(true)
    expect(removeWslTemperatureScript('/nonexistent/definitely-not-here.ps1'), 'an absent file is gone').toBe(true)
  })

  it('says false when the file survives, rather than reporting success', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-wsl-rm-'))
    const file = path.join(dir, 'cpu-temp.ps1')
    fs.writeFileSync(file, '# helper')

    vi.resetModules()
    vi.doMock('node:fs', async (importOriginal) => {
      const actual = await importOriginal<typeof fs>()
      // A failed unlink, the way an ACL refusal arrives.
      const rmSync = (): never => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      }
      return { ...actual, default: { ...actual, rmSync }, rmSync }
    })
    const { removeWslTemperatureScript } = await import('#src/providers/wsl-temperature')
    expect(removeWslTemperatureScript(file), 'the file is still there, so this must not claim success').toBe(false)

    vi.doUnmock('node:fs')
    vi.resetModules()
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('the write refusal', () => {
  it('tells an owned-by-another-account helper apart from an unwritable directory', () => {
    const source = readFileSync(new URL('../../src/api/wsl-temperature.ts', import.meta.url), 'utf8')
    expect(source).toContain('is owned by another account')
    expect(source).toMatch(/EACCES[\s\S]{0,120}EPERM/)
    expect(source).toContain('Remove-Item -LiteralPath')
  })
})
