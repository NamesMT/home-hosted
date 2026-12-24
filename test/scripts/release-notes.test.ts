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

const SECTIONS = [
  { version: '0.16.2', body: '**Restart the proxy.**' },
  { version: '0.16.0', body: '**Jobs left the server entry.** Run `home-hosted migrate`.' },
  { version: '0.15.0', body: '**A password is now an account.** Sign in as `default`.' },
]

describe('release-notes carries the migrations since the last breaking release', () => {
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
    const dir = project({ version: '1.0.0', sections: SECTIONS })
    fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '## v1.0.0\n \n## v0.9.0\nOld')
    expect(() => notes(dir, '1.0.0')).toThrow(/empty CHANGELOG/)
  })

  it('lists its own breaking line oldest first, and links to the rest', () => {
    const body = notes(project({ version: '0.16.3', sections: SECTIONS }), '0.16.3')
    expect(body).toMatch(/### 0\.16\.0\n[\s\S]*Jobs left[\s\S]*### 0\.16\.2\n[\s\S]*Restart the proxy/)
    expect(body, 'an earlier line has its own release page').not.toContain('A password is now an account')
    expect(body).toContain('.agentDocs/UPGRADING.md')
  })

  it('takes a major for the line from 1.0 on', () => {
    const sections = [{ version: '1.2.0', body: '**Since 1.2.**' }, { version: '1.0.0', body: '**Since 1.0.**' }, { version: '0.16.0', body: '**Before 1.0.**' }]
    const body = notes(project({ version: '1.3.0', sections }), '1.3.0')
    expect(body).toMatch(/Since 1\.0[\s\S]*Since 1\.2/)
    expect(body).not.toContain('Before 1.0')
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

  it('names a section unless it is the release\'s own and the only one', () => {
    const sections = SECTIONS.slice(1)
    expect(notes(project({ version: '0.16.0', sections }), '0.16.0')).not.toContain('### 0.16.0')
    expect(notes(project({ version: '0.16.1', sections }), '0.16.1')).toContain('### 0.16.0')
  })

  it('puts the migration above the changelog, not buried under it', () => {
    const dir = project({ version: '0.16.0', sections: SECTIONS })
    const body = notes(dir, '0.16.0')

    const upgrading = body.indexOf('## Upgrading')
    const firstChangelogHeading = body.search(/^### /m)
    expect(upgrading, 'the body must carry an Upgrading section').toBeGreaterThan(-1)
    expect(firstChangelogHeading, 'the body must still carry the changelog').toBeGreaterThan(-1)
    expect(upgrading, 'the migration is below the changelog, where nobody reads it').toBeLessThan(firstChangelogHeading)
    expect(body.trimStart().startsWith('## Upgrading'), 'the body must open with the migration').toBe(true)
  })

  it('ships the changelog alone when nothing needs a migration', () => {
    const dir = project({ version: '0.17.0', sections: SECTIONS })
    const body = notes(dir, '0.17.0')
    expect(body).toContain('- something')
    expect(body).not.toContain('## Upgrading')
  })
})
