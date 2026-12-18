import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Fails the run if the suite changed the developer's real state directory or the WSL2 `%ProgramData%` helper.
 * Snapshotted, not assumed absent: a developer may run a real panel on this machine.
 */

/** Every file under `dir`, with size and mtime, so a rewrite is visible even when the name is the same. */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (current: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    }
    catch {
      // Gone or unreadable between the listing and the walk: the parent's own stamp covers it.
      return
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      try {
        if (entry.isDirectory()) {
          walk(full)
          continue
        }
        const stat = fs.statSync(full)
        out.set(path.relative(dir, full), `${stat.size}:${stat.mtimeMs}`)
      }
      catch {
        out.set(path.relative(dir, full), 'unstatable')
      }
    }
  }
  walk(dir)
  return out
}

export interface RealHomeGuard {
  home: string
}

/** The one machine-wide location: the WSL2 temperature helper under the Windows host's `%ProgramData%`. */
const HOST_PROGRAM_DATA = '/mnt/c/ProgramData/home-hosted'

/**
 * Removes per-file state a killed run left behind (its `afterAll` never ran).
 * Safe here: `globalSetup` runs once, before any worker creates this run's dirs.
 */
function sweepAbandonedTemp(): void {
  const prefixes = ['hh-test-programdata-', 'hh-test-home-']
  let entries: string[]
  try {
    entries = fs.readdirSync(os.tmpdir())
  }
  catch {
    return
  }
  for (const name of entries) {
    if (!prefixes.some(prefix => name.startsWith(prefix)))
      continue
    const full = path.join(os.tmpdir(), name)
    try {
      fs.rmSync(full, { recursive: true, force: true })
    }
    catch {
      // Another run may hold it; leaving it is better than failing the suite over a temp directory.
    }
  }
}

export async function setup(): Promise<() => Promise<void>> {
  sweepAbandonedTemp()
  // `os.homedir()`, not `#src/helpers/paths`: that module resolves at import and must not load in the runner.
  const guarded = [path.join(os.homedir(), '.home-hosted'), HOST_PROGRAM_DATA]
  const before = new Map(guarded.map(dir => [dir, snapshot(dir)]))

  return async () => {
    const lines: string[] = []
    for (const dir of guarded) {
      const was = before.get(dir)!
      const now = snapshot(dir)
      const added = [...now.keys()].filter(key => !was.has(key))
      const changed = [...now.keys()].filter(key => was.has(key) && was.get(key) !== now.get(key))
      const removed = [...was.keys()].filter(key => !now.has(key))
      if (added.length + changed.length + removed.length === 0)
        continue
      lines.push(
        `the test run changed ${dir}`,
        ...added.map(file => `  created  ${file}`),
        ...changed.map(file => `  modified ${file}`),
        ...removed.map(file => `  deleted  ${file}`),
      )
    }
    if (lines.length === 0)
      return
    lines.push(
      '',
      'A test must not reach real state. `src/helpers/paths.ts` resolves `dataRoot` once at import, so a',
      'file that sets `process.env.HHOSTED_HOME` in its body is already too late; the WSL helper honours',
      '`HHOSTED_TEST_PROGRAMDATA`, which `test/support/test-home.ts` sets. Point the test at `mkdtemp`.',
      '',
    )
    throw new Error(lines.join('\n'))
  }
}
