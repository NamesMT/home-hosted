import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_NOTE_LENGTH, parseUpgradeNotes } from '#src/helpers/update-notice'

const repo = process.cwd()
const roots: string[] = []

afterEach(() => {
  for (const dir of roots.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/** The script reads its root from its own location, so cases run against a throwaway root. */
function project(upgrading: string): string {
  const dir = fs.mkdtempSync(path.join(repo, '.hh-notes-'))
  roots.push(dir)
  fs.cpSync(path.join(repo, 'scripts'), path.join(dir, 'scripts'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.agentDocs'))
  fs.writeFileSync(path.join(dir, '.agentDocs', 'UPGRADING.md'), upgrading)
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'home-hosted', version: '1.0.0', files: ['dist'] }))
  return dir
}

const run = (dir: string, ...args: string[]) => spawnSync(process.execPath, [path.join(dir, 'scripts', 'upgrade-notes.mjs'), ...args], { encoding: 'utf8' })

describe('upgrade-notes', () => {
  it('writes the bold sentences as plain text, up to the released version', () => {
    const dir = project('# Upgrading\n\n## 1.1.0\n\n**Later.**\n\n## 1.0.0\n\n**Run\n`migrate`**, see [x](y).\n\nMore detail.\n\n**Read [the docs](../docs/A.md).** Detail.\n\n**Before downgrading below 1.0, stop.**\n\n## 0.9.0\n\n**Before downgrading, stop.**\n')
    const result = run(dir, '--write', '1.0.0')
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))).toEqual({
      name: 'home-hosted',
      version: '1.0.0',
      files: ['dist'],
      upgradeNotes: { '1.0.0': ['Run `migrate`', 'Read the docs.'] },
    })
  })

  it('refuses a section panels could not show', () => {
    for (const body of ['Do this.', `**${'x'.repeat(MAX_NOTE_LENGTH + 1)}**`]) {
      const result = run(project(`## 1.0.0\n\n${body}\n`), '1.0.0')
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('## 1.0.0')
    }
  })

  it('reads this project\'s own notes into what a panel shows, none cut or dropped', () => {
    const result = run(repo, '99.0.0')
    expect(result.status, result.stderr).toBe(0)
    const written = JSON.parse(result.stdout) as Record<string, string[]>
    expect(Object.keys(written).length).toBeGreaterThan(0)
    expect(parseUpgradeNotes(written).map(note => note.text).sort()).toEqual(Object.values(written).flat().sort())
  })
})
