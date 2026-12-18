import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../helpers/strip-comments'
import { uiNames } from '../support/uis'

/** A command printed in the UI must exist: name the versioned CLI, not a repo-only package script. */
const root = fileURLToPath(new URL('../..', import.meta.url))
const repoRoot = root

const ANY_PNPM = /\bpnpm (?:run\s+)?[a-z][\w:-]*/g

const SUPPORTED = /\.(?:vue|ts|csv)$/

const COPY_SOURCES = /\.(?:vue|ts)$/

const PNPM_SCRIPT = /\bpnpm (?:run\s+)?([a-z][\w:-]*)/g

/**
 * A guard aimed at the panel's own source. `src/shared` is bundled into the UIs and loaded before
 * `--home` applies, so one file there names the account command without a home: a credential narrowed
 * to servers is refused by API code that cannot build a CLI invocation, and the CLI is the one place
 * asked to change it. It is named here so the exemption is a decision, not an accident.
 */
const HOME_FREE_HINTS = new Set(['src/shared/credential-grant.ts'])

function uiSources(): string[] {
  const files: string[] = []
  for (const ui of uiNames()) {
    for (const dir of ['src', 'i18n/sheets']) {
      const base = path.join(repoRoot, 'uis', ui, dir)
      if (!fs.existsSync(base))
        continue
      for (const entry of fs.readdirSync(base, { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && SUPPORTED.test(entry.name))
          files.push(path.join(entry.parentPath, entry.name))
      }
    }
  }
  return files
}

function packageScripts(): string[] {
  const parsed = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  return Object.keys(parsed.scripts ?? {})
}

describe('commands printed in the UI', () => {
  it('names a script that exists in package.json', () => {
    const scripts = packageScripts()
    const offenders: string[] = []
    for (const file of uiSources()) {
      // Comments are stripped: prose mentioning `pnpm install` is not a command shown to a user.
      const text = stripComments(fs.readFileSync(file, 'utf8'), file)
      for (const match of text.matchAll(PNPM_SCRIPT)) {
        if (!scripts.includes(match[1]!))
          offenders.push(`${path.relative(repoRoot, file)}: ${match[0]}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('prefers the CLI over a package script in copy a user reads', () => {
    const offenders: string[] = []
    for (const file of uiSources()) {
      if (!COPY_SOURCES.test(file))
        continue
      for (const match of stripComments(fs.readFileSync(file, 'utf8'), file).matchAll(ANY_PNPM))
        offenders.push(`${path.relative(repoRoot, file)}: ${match[0]}`)
    }
    expect(offenders).toEqual([])
  })

  /** `invocation()` carries `--home`; a literal hint would run the command against the default home. */
  it('uses invocation() for a command hint in server copy', () => {
    const offenders: string[] = []
    let scanned = 0
    for (const entry of fs.readdirSync(path.join(repoRoot, 'src'), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts'))
        continue
      const file = path.join(entry.parentPath, entry.name)
      const relative = path.relative(repoRoot, file).replaceAll('\\', '/')
      /** Exemptions are named, not inferred: `src/shared` cannot import `cli/io`, and `cli/io.ts` is `invocation()` itself. */
      if (relative === 'src/cli/io.ts' || relative === 'src/cli/import-plan.ts')
        continue
      if (HOME_FREE_HINTS.has(relative))
        continue
      // A script generated for a Windows host, where the panel's own `invocation()` would be wrong. Not a hint.
      if (relative === 'src/providers/wsl-temperature.ts')
        continue
      scanned += 1
      const source = stripComments(fs.readFileSync(file, 'utf8'), file)
      for (const match of source.matchAll(/`[^`\n]*home-hosted [a-z][^`\n]*`/g)) {
        if (match[0].includes('${invocation()'))
          continue
        /** A status sentence nobody types, not a hint to run something. */
        if (/home-hosted (?:is|was) not running|home-hosted is already running|no home-hosted state/.test(match[0]))
          continue
        /** Service definitions and the ownership marker, not hints: a `--home` there would name the writing machine. */
        if (relative === 'src/cli/service.ts')
          continue
        offenders.push(`${relative}: ${match[0].slice(0, 90)}`)
      }
    }
    expect(scanned, 'the scan found no server sources — a broken glob would pass for free').toBeGreaterThan(30)
    expect(offenders, 'a command hint must carry --home; use invocation()').toEqual([])
  })
})
