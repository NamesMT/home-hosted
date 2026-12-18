import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { writeFileAtomic } from '#src/helpers/atomic'
import { ensureStateDir, hhDir } from '#src/helpers/paths'

/** Skipped on Windows: there are no POSIX mode bits to assert. */
describe.skipIf(process.platform === 'win32')('ensureStateDir', () => {
  it('creates .hh at 0700 when a file deep inside it is the first thing written', () => {
    fs.rmSync(hhDir, { recursive: true, force: true })
    writeFileAtomic(path.join(hhDir, 'default', 'settings.json'), '{}\n')
    expect(fs.statSync(hhDir).mode & 0o777).toBe(0o700)
  })

  it('creates a directory outside .hh as asked, without touching .hh', () => {
    fs.rmSync(hhDir, { recursive: true, force: true })
    const outside = path.join(path.dirname(hhDir), 'elsewhere', 'deep')
    ensureStateDir(outside)
    expect(fs.existsSync(outside)).toBe(true)
    expect(fs.existsSync(hhDir)).toBe(false)
  })

  it('honours an explicit mode for the directory itself', () => {
    const secret = path.join(hhDir, '.proxy', 'bin')
    fs.rmSync(hhDir, { recursive: true, force: true })
    ensureStateDir(secret, 0o700)
    expect((fs.statSync(hhDir).mode & 0o777).toString(8), '.hh must not be world-readable').toBe('700')
    expect((fs.statSync(secret).mode & 0o777).toString(8), 'the proxy bin holds a downloaded engine').toBe('700')

    const plain = path.join(hhDir, 'plain')
    ensureStateDir(plain)
    expect(fs.statSync(plain).mode & 0o777).toBe(0o777 & ~process.umask())
  })

  /** The names a state directory goes by, hoisted so the regex is written once. */
  const STATE_NAMES = /\b(?:hhDir|workspaceDir|workspaceJobsPath|proxyStateDir|proxyBinDir|proxyEngineDir|stateDir)\b/

  it('no src module creates a directory inside .hh without the helper', () => {
    const offenders: string[] = []
    let scanned = 0
    for (const entry of fs.readdirSync(path.join(process.cwd(), 'src'), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts'))
        continue
      if (entry.name === 'paths.ts')
        continue
      scanned += 1
      const file = path.join(entry.parentPath, entry.name)
      const relative = path.relative(process.cwd(), file).replaceAll(String.fromCharCode(92) + String.fromCharCode(92), '/')
      const source = fs.readFileSync(file, 'utf8')
      for (const match of source.matchAll(/fs\.mkdirSync\([^,)]+/g)) {
        const argument = match[0].trim()
        /** The two files that legitimately create a directory outside `.hh`; a new bypass must be added deliberately. */
        if (relative === 'src/services/init.ts' || relative === 'src/cli/service.ts')
          continue
        const isState = /this\.options\.\w*Dir/.test(argument)
          || STATE_NAMES.test(source)
        if (isState)
          offenders.push(`${path.relative(process.cwd(), file)}: ${match[0].trim()}`)
      }
    }
    expect(scanned, 'the scan found no sources — a broken glob would pass for free').toBeGreaterThan(50)
    expect(offenders, 'use ensureStateDir(), which also fixes .hh itself').toEqual([])
  })
})
