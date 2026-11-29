import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../helpers/strip-comments'

/** Reachability in one file only: a repo-wide dead-export scan gave ~230 mostly false positives. */
const root = fileURLToPath(new URL('../..', import.meta.url))

function source(rel: string): string {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

/** Git's list, not a walk: a walk reads build output moved aside mid-rename and worktrees under .claude/. */
function searchableFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--', '*.ts', '*.vue'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .map(file => path.join(root, file))
    .filter(file => fs.existsSync(file))
}

describe('state builders', () => {
  it('has no builder that nothing references', () => {
    const files = searchableFiles()
    expect(files.length).toBeGreaterThan(60)

    // Comments are stripped first, so prose naming a builder does not count as a use.
    const deComment = (text: string, file: string): string => stripComments(text, file)
    const bodies = files.map(file => ({ rel: path.relative(root, file).replaceAll('\\', '/'), text: deComment(fs.readFileSync(file, 'utf8'), file) }))
    const state = deComment(source('src/services/state.ts'), 'state.ts')
    const builders = [...state.matchAll(/^export function (build\w+)\(/gm)].map(m => m[1]!)
    // Named, not counted, so a regex that stops matching shows up as a missing name.
    expect(builders, 'the builders this file is expected to export').toEqual(['buildControlView', 'buildWorkspaceView'])

    const orphans = builders.filter((name) => {
      const uses = bodies
        .filter(file => file.rel !== 'src/services/state.ts')
        .reduce((total, file) => total + [...file.text.matchAll(new RegExp(`\\b${name}\\b`, 'g'))].length, 0)
      const insideOwnBody = [...state.matchAll(new RegExp(`\\b${name}\\b`, 'g'))].length
      return uses === 0 && insideOwnBody === 1
    })

    expect(orphans, 'a builder with no caller is dead code, not an API').toEqual([])
  })
})
