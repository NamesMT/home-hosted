import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { processCarriesServerId } from '#src/providers/proc'

const execFileAsync = promisify(execFile)

/** What the panel actually spawned for an entry: the argv it has to recognize again. */
export interface SpawnInfo {
  command: string
  args: string[]
  cwd: string
}

/**
 * Splits a Windows `CommandLine` into words, undoing its quoting and its `\"` escapes, so it
 * compares against the argv the panel spawned.
 */
export function splitCommandLine(line: string): string[] {
  const words: string[] = []
  let current = ''
  let quoted = false
  let started = false

  const chars = [...line.trim()]
  for (let index = 0; index < chars.length; index += 1) {
    const char = chars[index]!

    // A backslash run escapes only the quote that follows it; any other backslash is literal.
    if (char === '\\') {
      let run = 0
      while (chars[index + run] === '\\') run += 1
      const next = chars[index + run]
      if (next !== '"') {
        current += '\\'.repeat(run)
        started = true
        index += run - 1
        continue
      }
      // 2n backslashes then a quote: n literal backslashes, and the quote is a real
      // delimiter. 2n+1: n literal backslashes and a literal quote.
      current += '\\'.repeat(Math.floor(run / 2))
      started = true
      if (run % 2 === 1) {
        current += '"'
        index += run
        continue
      }
      quoted = !quoted
      index += run
      continue
    }

    if (char === '"') {
      quoted = !quoted
      started = true
      continue
    }
    if (!quoted && /\s/.test(char)) {
      if (started)
        words.push(current)
      current = ''
      started = false
      continue
    }
    current += char
    started = true
  }

  if (started)
    words.push(current)
  return words
}

function comparable(target: string): string {
  // Quotes around a whole word are stripped, whitespace never: a whitespace argument is still an argument.
  const value = target.replace(/^"(.*)"$/, '$1').replace(/\\(?=")/g, '')
  return process.platform === 'win32' ? value.toLowerCase() : value
}

/**
 * Literal argument comparison, modulo Windows case folding and quoting (quotes and backslashes are
 * dropped from both sides). Deliberately not `sameWord`: a basename match here is what `reclaim` kills.
 */
function sameArg(a: string, b: string): boolean {
  const normalize = (value: string): string => comparable(value).replace(/["\\]/g, '')
  return normalize(a) === normalize(b)
}

function isBare(value: string): boolean {
  return !value.includes('/') && !value.includes('\\')
}

/**
 * The same file spelled differently compares equal, but only while one spelling is a bare name
 * (`node` vs `/usr/bin/node`). Two spellings with directories are two files: a false match adopts
 * or kills a stranger.
 */
function sameWord(a: string, b: string): boolean {
  const left = comparable(a)
  const right = comparable(b)
  if (left === right)
    return true
  if (!isBare(left) && !isBare(right))
    return false
  return path.basename(left) === path.basename(right)
    || (path.extname(b) === '' && path.basename(left, path.extname(left)) === right)
    || (path.extname(a) === '' && path.basename(right, path.extname(right)) === left)
}

/**
 * True when a process's argv is the entry's own: the image matches (image path or first word) and
 * the following words open with the entry's args, compared literally — so a self-restarting wrapper
 * that appends flags still matches.
 *
 * `words` must already be the process's argv: re-joining `/proc/<pid>/cmdline` into a string
 * corrupts it.
 */
export function matchesSpawn(info: { words: string[], imagePath?: string | null }, spawn: SpawnInfo): boolean {
  const { words } = info
  const first = words[0] ?? ''

  // A shim or interpreter may report its own image while the argv still carries what we passed.
  const imageMatches = sameWord(first, spawn.command)
    || (info.imagePath != null && info.imagePath !== '' && sameWord(info.imagePath, spawn.command))
  if (!imageMatches)
    return false

  // A process must have more words than we have args.
  const offset = sameWord(first, spawn.command) ? 1 : 0
  if (words.length < spawn.args.length + offset)
    return false

  return spawn.args.every((arg, index) => sameArg(words[index + offset]!, arg))
}

export async function processArgv(pid: number): Promise<string[] | null> {
  if (process.platform === 'win32')
    return null

  if (process.platform === 'linux') {
    try {
      const raw = await fs.promises.readFile(`/proc/${pid}/cmdline`)
      // Drop only the final empty element: an argument may itself be empty.
      const words = raw.toString('utf8').split('\0')
      if (words.at(-1) === '')
        words.pop()
      return words.length > 0 ? words : null
    }
    catch {
      return null
    }
  }

  try {
    const { stdout } = await execFileAsync('ps', ['-p', String(pid), '-ww', '-o', 'command='], { timeout: 3000 })
    // `ps` joins argv unquoted, so an argument with a space cannot be split back; that entry then fails
    // to match and blocks, the safe direction.
    const words = splitCommandLine(stdout.trim())
    return words.length > 0 ? words : null
  }
  catch {
    return null
  }
}

const windowsFilter = /^\d+$/

/** The header and first record of `ConvertTo-Csv` output (`a,"b""c"` is three fields). */
function parseCsvRows(output: string): [string[] | null, string[] | null] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false

  for (let index = 0; index < output.length; index++) {
    const char = output[index]!
    if (quoted) {
      if (char !== '"') {
        field += char
        continue
      }
      if (output[index + 1] === '"') {
        field += '"'
        index++
        continue
      }
      quoted = false
      continue
    }

    if (char === '"') {
      quoted = true
      continue
    }
    if (char === ',') {
      row.push(field)
      field = ''
      continue
    }
    if (char === '\n') {
      row.push(field.replace(/\r$/, ''))
      rows.push(row)
      row = []
      field = ''
      continue
    }
    field += char
  }

  if (field.length > 0 || row.length > 0)
    rows.push([...row, field.replace(/\r$/, '')])

  return [rows[0] ?? null, rows[1] ?? null]
}

/**
 * `Win32_Process` for one pid, or null. The PowerShell round trip costs seconds on a cold runner,
 * and CSV (not JSON) survives an argv containing a quote or newline.
 */
async function windowsProcessInfo(pid: number): Promise<{ commandLine: string, imagePath: string | null } | null> {
  if (!windowsFilter.test(String(pid)))
    return null

  try {
    const script = `Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" | Select-Object CommandLine,ExecutablePath | ConvertTo-Csv -NoTypeInformation`
    const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 20000, windowsHide: true })
    const [headers, values] = parseCsvRows(stdout)
    if (!headers || !values)
      return null

    const commandLineIndex = headers.indexOf('CommandLine')
    const imageIndex = headers.indexOf('ExecutablePath')
    const commandLine = commandLineIndex >= 0 ? values[commandLineIndex] : undefined
    if (commandLine === undefined || commandLine.length === 0)
      return null

    const imagePath = imageIndex >= 0 ? values[imageIndex] : undefined
    return { commandLine, imagePath: imagePath && imagePath.length > 0 ? imagePath : null }
  }
  catch {
    return null
  }
}

/**
 * Which pids look like this entry's own detached successor: the environment marker where readable,
 * otherwise the entry's argv (all Windows exposes).
 */
export async function identifyHolders(serverId: string, spawn: SpawnInfo, pids: number[]): Promise<number[]> {
  const found: number[] = []

  for (const pid of pids) {
    if (await processCarriesServerId(pid, serverId)) {
      found.push(pid)
      continue
    }

    // An empty argv proves nothing, so a marker is the only way in without it.
    if (spawn.args.length === 0)
      continue

    if (process.platform === 'win32') {
      const info = await windowsProcessInfo(pid)
      if (info && matchesSpawn({ words: splitCommandLine(info.commandLine), imagePath: info.imagePath }, spawn))
        found.push(pid)
      continue
    }

    const argv = await processArgv(pid)
    if (argv !== null && matchesSpawn({ words: argv }, spawn))
      found.push(pid)
  }

  return found
}
