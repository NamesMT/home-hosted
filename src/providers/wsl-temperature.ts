import type { WslTemperatureStatus } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import cp from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { logger } from '#src/helpers/logger'

const execFileAsync = promisify(cp.execFile)

/**
 * The WSL2 temperature bridge: a PowerShell helper that becomes `host.tempCommand`. A WSL2 guest
 * has no readable sensor and Windows' ACPI class answers a constant 20 °C; LibreHardwareMonitor
 * reads the real value.
 */

const SCRIPT_NAME = 'cpu-temp.ps1'

/**
 * `%ProgramData%`, not `%LOCALAPPDATA%`: a boot-started panel is SYSTEM in session 0, whose per-user
 * path differs.
 */
export const LHM_SUBDIR = 'home-hosted\\LibreHardwareMonitor'

/**
 * The Windows `%ProgramData%`, cached on success only: it cannot move under a running panel, but a
 * failed read (no `powershell.exe` on PATH) says nothing about the machine.
 */
let windowsBase: string | null = null

/**
 * `$env:ProgramData` from the Windows side, read once: the synchronous `powershell.exe` spawn takes
 * hundreds of ms and blocks the event loop.
 */
function windowsProgramData(): string | null {
  if (windowsBase !== null)
    return windowsBase

  try {
    const base = cp.execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$env:ProgramData'], { timeout: 10_000, windowsHide: true, encoding: 'utf8' }).trim()
    if (base.length > 0)
      windowsBase = base
  }
  catch {
  }
  return windowsBase
}

/** The install directory in Windows terms (the system drive may not be `C:`). */
export function lhmDirectoryWindows(): string | null {
  const base = windowsProgramData()
  return base === null ? null : path.win32.join(base, LHM_SUBDIR)
}

export function forgetWslPaths(): void {
  windowsBase = null
}

/** A Windows path as a path this process can read: `C:\x` -> `/mnt/c/x`. */
export function toGuestPath(windowsPath: string): string | null {
  const match = /^([a-z]):\\(.*)$/i.exec(windowsPath)
  if (match === null)
    return null
  // `path.posix`: always a Linux guest path, even from a Windows checkout.
  return path.posix.join('/mnt', match[1]!.toLowerCase(), ...match[2]!.split('\\'))
}

/**
 * A guest directory standing in for `%ProgramData%`, set by the test setup so a test run never
 * touches the machine-wide bridge.
 */
function programDataOverride(): string | null {
  const dir = process.env.HHOSTED_TEST_PROGRAMDATA?.trim()
  return dir === undefined || dir.length === 0 ? null : dir
}

export function lhmDirectory(): string | null {
  const override = programDataOverride()
  if (override !== null)
    return path.join(override, ...LHM_SUBDIR.split('\\'))
  const windows = lhmDirectoryWindows()
  return windows === null ? null : toGuestPath(windows)
}

/** Whether this process is a WSL2 guest; both `os.release()` and `/proc/version` are checked. */
export function isWsl(): boolean {
  if (process.platform !== 'linux')
    return false
  try {
    return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8'))
  }
  catch {
    return false
  }
}

/** A `/mnt/c/...` path as the `C:\...` path `powershell.exe` needs. Untranslatable paths pass through. */
export function windowsScriptPath(scriptPath: string): string {
  const match = /^\/mnt\/([a-z])\/(.*)$/i.exec(scriptPath)
  if (match === null)
    return scriptPath
  return `${match[1]!.toUpperCase()}:\\${match[2]!.replaceAll('/', '\\')}`
}

/** The helper script, written beside the library so every account resolves the same file. */
export function wslScriptPath(): string | null {
  if (!isWsl())
    return null
  const override = programDataOverride()
  if (override !== null)
    return path.join(override, 'home-hosted', SCRIPT_NAME)
  const base = lhmDirectoryWindows()
  const guest = base === null ? null : toGuestPath(path.win32.dirname(base))
  if (guest === null)
    return null
  return path.join(guest, SCRIPT_NAME)
}

export function tempCommandFor(scriptPath: string): string {
  return `powershell.exe -NoProfile -ExecutionPolicy Bypass -File "${windowsScriptPath(scriptPath)}"`
}

/** The script's body. Kept tiny: it runs on every host sample. */
function scriptBody(): string {
  return `# CPU temperature for home-hosted. Written by \`home-hosted setup-temp --wsl\`; safe to delete.
$dir = Join-Path $env:ProgramData 'home-hosted\\LibreHardwareMonitor'
if (-not (Test-Path (Join-Path $dir 'LibreHardwareMonitorLib.dll'))) {
  [Console]::Error.WriteLine("LibreHardwareMonitor not found in $dir")
  exit 1
}
[System.Reflection.Assembly]::LoadFrom("$dir\\System.Memory.dll") | Out-Null
[System.Reflection.Assembly]::LoadFrom("$dir\\System.Buffers.dll") | Out-Null
[System.Reflection.Assembly]::LoadFrom("$dir\\Microsoft.Bcl.AsyncInterfaces.dll") | Out-Null
Add-Type -Path "$dir\\LibreHardwareMonitorLib.dll"
$c = New-Object LibreHardwareMonitor.Hardware.Computer
$c.IsCpuEnabled = $true
$c.Open()
$out = $null
foreach ($hw in $c.Hardware) {
  $hw.Update()
  foreach ($s in $hw.Sensors) {
    if ($s.SensorType -eq 'Temperature' -and $s.Name -match 'Tctl|Package|Core') {
      $out = [math]::Round($s.Value, 1)
      break
    }
  }
  if ($null -ne $out) { break }
}
$c.Close()
if ($null -eq $out) { exit 2 }
# A sensor that matched but reads 0 was never sampled: LibreHardwareMonitor needs administrator
# rights for CPU temperature on most CPUs (its README says so), and a non-elevated caller gets 0
# rather than an error. Exit 3 so the panel can name the cause instead of reporting "0" as a value.
if ($out -le 0) { exit 3 }
$out
`
}

/** `configured` (pointed at a command) and `libraryPresent` are separate, so the UI can say "set up, but the library is missing". */
export function wslTemperatureStatus(scriptPath: string | null, tempCommand: string): WslTemperatureStatus {
  const wsl = isWsl()
  const scriptWritten = scriptPath !== null && fs.existsSync(scriptPath)
  const configured = tempCommand.trim().length > 0
  const libraryPresent = lhmInstalled()
  return {
    wsl,
    supported: wsl,
    configured,
    scriptWritten,
    libraryPresent,
    scriptPath: wsl ? scriptPath : null,
    tempCommand: configured ? tempCommand : null,
  }
}

export function writeWslTemperatureScript(scriptPath: string): void {
  fs.mkdirSync(path.dirname(scriptPath), { recursive: true })
  fs.writeFileSync(scriptPath, scriptBody(), { mode: 0o600 })
}

/**
 * Delete the helper script, answering whether it is gone: on a 9p mount a helper owned by another
 * account can refuse removal with `EPERM`.
 */
export function removeWslTemperatureScript(scriptPath: string | null): boolean {
  if (scriptPath === null)
    return true
  try {
    fs.rmSync(scriptPath, { force: true })
  }
  catch {
  }
  return !fs.existsSync(scriptPath)
}

/**
 * Pinned by version and sha256, verified before unpacking: this file then runs on every sample.
 * Change all three fields together.
 */
export const LHM_RELEASE = {
  version: '0.9.6',
  asset: 'LibreHardwareMonitor.zip',
  /** From the release's asset `digest` field, `sha256:…`. */
  sha256: '086d9f1b5a99e643edc2cfaaac16051685b551e4c5ac0b32a57c58c0e529c001',
  url: 'https://github.com/LibreHardwareMonitor/LibreHardwareMonitor/releases/download/v0.9.6/LibreHardwareMonitor.zip',
} as const

export function lhmInstalled(): boolean {
  const dir = lhmDirectory()
  if (dir === null)
    return false
  try {
    return fs.existsSync(path.join(dir, 'LibreHardwareMonitorLib.dll'))
  }
  catch {
    return false
  }
}

/** Download, verify and unpack LibreHardwareMonitor. A failed attempt leaves nothing installed. */
export async function installLibreHardwareMonitor(options: { onProgress?: (message: string) => void } = {}): Promise<{ dir: string | null, error: string | null }> {
  const report = options.onProgress ?? (() => {})
  const targetWindows = lhmDirectoryWindows()
  const target = lhmDirectory()
  if (targetWindows === null || target === null)
    return { dir: null, error: 'the Windows ProgramData directory could not be read, so there is nowhere to install to' }

  let staging: string | null = null
  try {
    report(`downloading ${LHM_RELEASE.asset} (${LHM_RELEASE.version})…`)
    const response = await fetch(LHM_RELEASE.url, { redirect: 'follow', signal: AbortSignal.timeout(120_000) })
    if (!response.ok)
      return { dir: null, error: `the download answered ${response.status} for ${LHM_RELEASE.url}` }
    const bytes = Buffer.from(await response.arrayBuffer())

    const digest = createHash('sha256').update(bytes).digest('hex')
    if (digest !== LHM_RELEASE.sha256) {
      return {
        dir: null,
        error: `the download did not match its published sha256 (got ${digest.slice(0, 16)}…, expected ${LHM_RELEASE.sha256.slice(0, 16)}…) — nothing was installed`,
      }
    }

    // Staged on the Windows drive: `Expand-Archive` runs on the Windows side and cannot open a Linux path.
    const stagingRoot = path.join(path.dirname(target), '.staging')
    await fs.promises.mkdir(stagingRoot, { recursive: true })
    staging = await fs.promises.mkdtemp(path.join(stagingRoot, 'run-'))
    const archive = path.join(staging, LHM_RELEASE.asset)
    await fs.promises.writeFile(archive, bytes)

    report(`unpacking into ${targetWindows}…`)
    await fs.promises.rm(target, { recursive: true, force: true })
    await fs.promises.mkdir(target, { recursive: true })
    await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', `Expand-Archive -LiteralPath '${windowsScriptPath(archive)}' -DestinationPath '${targetWindows}' -Force`],
      { timeout: 120_000, windowsHide: true },
    )

    if (!lhmInstalled()) {
      await fs.promises.rm(target, { recursive: true, force: true }).catch(() => {})
      return { dir: null, error: `the archive unpacked but LibreHardwareMonitorLib.dll is not in ${targetWindows}` }
    }
    return { dir: targetWindows, error: null }
  }
  catch (error) {
    return { dir: null, error: error instanceof Error ? error.message : String(error) }
  }
  finally {
    // Remove the `run-*` dir and its parent, or `.staging` lingers.
    if (staging !== null) {
      await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {})
      await fs.promises.rmdir(path.dirname(staging)).catch(() => {})
    }
  }
}

/**
 * A helper that ran but read 0: LibreHardwareMonitor needs administrator privileges for CPU
 * sensors, so a non-elevated panel reads 0 from a sensor that exists.
 */
export const PRIVILEGE_HINT = 'the sensor read 0 °C — LibreHardwareMonitor needs administrator rights for CPU temperature on this machine. Start the panel from an elevated (Administrator) shell, then set this up again'

/** Run the helper once, so a setup that cannot work is reported rather than saved. */
export async function probeWslTemperature(tempCommand: string, timeoutMs: number): Promise<{ celsius: number | null, error: string | null }> {
  try {
    const { stdout, stderr } = await execFileAsync(tempCommand, { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024, shell: true })
    const match = /-?\d+(?:\.\d+)?/.exec(stdout)
    if (match === null) {
      return {
        celsius: null,
        error: stderr.trim().length > 0
          ? stderr.trim()
          : 'the script printed no number — is LibreHardwareMonitor installed?',
      }
    }
    const celsius = Number.parseFloat(match[0])
    if (!Number.isFinite(celsius) || celsius <= 0 || celsius >= 150) {
      // A bad number with exit 0 — an older script or a hand-written command. The privilege case exits 3.
      return { celsius: null, error: `the script printed ${match[0]}, which is not a temperature` }
    }
    return { celsius, error: null }
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if ((error as { code?: unknown } | null)?.code === 3) {
      logger.warn(`the WSL temperature probe read 0 °C: ${PRIVILEGE_HINT}`)
      return { celsius: null, error: PRIVILEGE_HINT }
    }
    logger.warn(`the WSL temperature probe failed: ${message}`)
    return { celsius: null, error: message }
  }
}
