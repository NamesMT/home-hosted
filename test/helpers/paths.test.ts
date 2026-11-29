import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from './strip-comments'

/** Deliberately narrow, on one file: a repo-wide unused-export scan was nearly all false positives. */
const root = fileURLToPath(new URL('../..', import.meta.url))

/** Git's tracked list: a directory walk reads nested worktrees and mid-rename build output. */
function searchableFiles(): string[] {
  return execFileSync('git', ['ls-files', '-z', '--', '*.ts', '*.vue'], { cwd: root, encoding: 'utf8' })
    .split('\0')
    .filter(Boolean)
    .map(file => path.join(root, file))
    .filter(file => fs.existsSync(file))
}

describe('path helpers', () => {
  it('exports nothing that no caller uses', () => {
    const files = searchableFiles()
    expect(files.length).toBeGreaterThan(60)

    // Comments are stripped first: this file's own prose names a removed helper, which would count as a use.
    const deComment = (text: string, file: string): string => stripComments(text, file)
    const bodies = files.map(file => ({ rel: path.relative(root, file).replaceAll('\\', '/'), text: deComment(fs.readFileSync(file, 'utf8'), file) }))

    const source = deComment(fs.readFileSync(path.join(root, 'src/helpers/paths.ts'), 'utf8'), 'paths.ts')
    const exported = [...source.matchAll(/^export (?:function|const) (\w+)/gm)].map(m => m[1]!)
    expect(exported.length, 'expected the layout exports').toBeGreaterThan(10)

    const orphans = exported.filter((name) => {
      const elsewhere = bodies
        .filter(file => file.rel !== 'src/helpers/paths.ts')
        .reduce((total, file) => total + [...file.text.matchAll(new RegExp(`\\b${name}\\b`, 'g'))].length, 0)
      // One occurrence inside the file is the declaration itself; a second means it uses itself.
      const inside = [...source.matchAll(new RegExp(`\\b${name}\\b`, 'g'))].length
      return elsewhere === 0 && inside === 1
    })

    expect(orphans, 'an unreachable path helper reads as the layout table and changes nothing').toEqual([])
  })
})
