import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'

/** The script reads its root from its own location, so cases run against a throwaway root. */
const repo = process.cwd()
const roots: string[] = []

afterEach(() => {
  for (const dir of roots.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/**
 * A root holding the script, a CHANGELOG section for `version`, and the given UPGRADING sections in
 * the order they appear in the document (which is newest-first, as the real file is).
 */
function project(options: { version: string, sections: Array<{ version: string, body: string }> }): string {
  const dir = fs.mkdtempSync(path.join(repo, '.hh-notes-'))
  roots.push(dir)
  fs.cpSync(path.join(repo, 'scripts'), path.join(dir, 'scripts'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.agentDocs'), { recursive: true })

  fs.writeFileSync(
    path.join(dir, 'CHANGELOG.md'),
    `# Changelog\n\n## v${options.version}\n\n### Fixes\n\n- something\n\n## v0.13.0\n\n- older\n`,
  )

  const upgrading = ['# Upgrading', '']
  for (const section of options.sections) {
    upgrading.push(`## ${section.version}`, '', section.body, '')
  }
  fs.writeFileSync(path.join(dir, '.agentDocs', 'UPGRADING.md'), upgrading.join('\n'))
  return dir
}

function notes(dir: string, version: string): string {
  const result = spawnSync(process.execPath, [path.join(dir, 'scripts', 'release-notes.mjs'), version], { encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`release-notes exited ${result.status}: ${result.stderr}`)
  return result.stdout
}

const THREE = [
  { version: '0.16.0', body: '**Jobs left the server entry.** Run `home-hosted migrate`.' },
  { version: '0.15.0', body: '**A password is now an account.** Sign in as `default`.' },
  { version: '0.14.0', body: '**Exposing the panel needs 12 characters.**' },
]

describe('release-notes carries every pending migration', () => {
  it('omits later prereleases and the stable release from a preview', () => {
    const dir = project({
      version: '1.0.0-rc.2',
      sections: [
        { version: '1.0.0', body: 'Stable only' },
        { version: '1.0.0-rc.10', body: 'Later preview' },
        { version: '1.0.0-rc.2', body: 'Current preview' },
        { version: '1.0.0-rc.1', body: 'Earlier preview' },
      ],
    })
    const body = notes(dir, '1.0.0-rc.2')
    expect(body).toMatch(/Earlier preview[\s\S]+Current preview/)
    expect(body).not.toContain('Later preview')
    expect(body).not.toContain('Stable only')
  })

  it('rejects empty notes even when upgrade instructions exist', () => {
    const dir = project({ version: '1.0.0', sections: THREE })
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '## v1.0.0\n \n## v0.9.0\nOld')
    expect(() => notes(dir, '1.0.0')).toThrow(/empty CHANGELOG/)
  })

  it('includes all earlier sections, not only the one whose number matches', () => {
    const dir = project({ version: '0.16.0', sections: THREE })
    const body = notes(dir, '0.16.0')

    expect(body).toContain('Jobs left the server entry')
    expect(body, 'the account migration was dropped').toContain('A password is now an account')
    expect(body, 'the exposure migration was dropped').toContain('Exposing the panel needs 12 characters')
  })

  it('orders them oldest first, which is the order they must be applied', () => {
    const dir = project({ version: '0.16.0', sections: THREE })
    const body = notes(dir, '0.16.0')

    const exposure = body.indexOf('Exposing the panel needs 12 characters')
    const accounts = body.indexOf('A password is now an account')
    const jobs = body.indexOf('Jobs left the server entry')
    expect(exposure).toBeLessThan(accounts)
    expect(accounts).toBeLessThan(jobs)
  })

  it('leaves out a section for a later release', () => {
    const dir = project({
      version: '0.15.0',
      sections: [
        { version: '0.16.0', body: '**A future change nobody should read yet.**' },
        { version: '0.15.0', body: '**A password is now an account.**' },
      ],
    })
    const body = notes(dir, '0.15.0')
    expect(body).toContain('A password is now an account')
    expect(body, 'a later release leaked into this body').not.toContain('A future change nobody should read yet')
  })

  it('prints one section without a sub-heading, and several with them', () => {
    const single = project({ version: '0.14.0', sections: [{ version: '0.14.0', body: '**Only one change.**' }] })
    expect(notes(single, '0.14.0')).not.toContain('### 0.14.0')

    const many = project({ version: '0.16.0', sections: THREE })
    const body = notes(many, '0.16.0')
    for (const version of ['0.14.0', '0.15.0', '0.16.0'])
      expect(body, `no sub-heading for ${version}`).toContain(`### ${version}`)
  })

  it('puts the migration above the changelog, not buried under it', () => {
    const dir = project({ version: '0.16.0', sections: THREE })
    const body = notes(dir, '0.16.0')

    const upgrading = body.indexOf('## Upgrading')
    const firstChangelogHeading = body.search(/^### /m)
    expect(upgrading, 'the body must carry an Upgrading section').toBeGreaterThan(-1)
    expect(firstChangelogHeading, 'the body must still carry the changelog').toBeGreaterThan(-1)
    expect(upgrading, 'the migration is below the changelog, where nobody reads it').toBeLessThan(firstChangelogHeading)
    expect(body.trimStart().startsWith('## Upgrading'), 'the body must open with the migration').toBe(true)
  })

  it('ships the changelog alone when nothing needs a migration', () => {
    const dir = project({ version: '0.14.0', sections: [] })
    const body = notes(dir, '0.14.0')
    expect(body).toContain('- something')
    expect(body).not.toContain('## Upgrading')
  })
})
