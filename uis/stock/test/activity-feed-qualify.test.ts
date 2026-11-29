import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../../../test/helpers/strip-comments'
import { openingTags } from '../../../test/helpers/template-render'

/**
 * Server ids and labels are unique only per workspace, so a cross-workspace feed must qualify each row.
 * A template scan, so the next feed added to a cross-workspace page is caught too.
 */
const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const srcDir = path.join(root, 'src')

function vueFiles(): string[] {
  const found: string[] = []
  for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.vue'))
      found.push(path.join(entry.parentPath, entry.name))
  }
  return found.sort()
}

/** Each opening `<ActivityFeed …>` tag, self-closing or paired, comments stripped. */
function feedTags(source: string): string[] {
  return openingTags(templateRegion(source), 'ActivityFeed')
}

/** `control.allServers` is the all-workspaces list; per-workspace pages pass their own `servers`. */
function spansWorkspaces(source: string): boolean {
  return /control\.allServers/.test(source)
}

describe('a cross-workspace activity feed names the workspace', () => {
  it('finds the call sites, so a broken matcher cannot pass for free', () => {
    const total = vueFiles().reduce((sum, file) => sum + feedTags(fs.readFileSync(file, 'utf8')).length, 0)
    expect(total).toBeGreaterThanOrEqual(3)
  })

  it('finds the cross-workspace page, so the rule cannot hold vacuously', () => {
    const spanning = vueFiles().filter((file) => {
      const source = fs.readFileSync(file, 'utf8')
      return feedTags(source).length > 0 && spansWorkspaces(source)
    })
    expect(spanning.map(file => path.basename(file))).toContain('GlobalOverviewView.vue')
  })

  it('passes `qualify` on every feed a cross-workspace page renders', () => {
    const offenders: string[] = []
    for (const file of vueFiles()) {
      const source = fs.readFileSync(file, 'utf8')
      if (!spansWorkspaces(source))
        continue
      for (const tag of feedTags(source)) {
        if (!/(?<![\w.-]):?qualify\b/.test(tag))
          offenders.push(path.basename(file))
      }
    }
    expect(offenders).toEqual([])
  })

  it('leaves a single-workspace feed alone, where the prefix is noise', () => {
    const scoped = vueFiles().filter((file) => {
      const source = fs.readFileSync(file, 'utf8')
      return feedTags(source).length > 0 && !spansWorkspaces(source)
    })
    expect(scoped.length).toBeGreaterThanOrEqual(2)
    for (const file of scoped) {
      for (const tag of feedTags(fs.readFileSync(file, 'utf8')))
        expect(tag, `${path.basename(file)} needs no workspace prefix`).not.toMatch(/(?<![\w.-]):?qualify\b/)
    }
  })
})
