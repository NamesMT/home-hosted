import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../../../test/helpers/strip-comments'
import { openingTags } from '../../../test/helpers/template-render'

/** Only the caller knows whether its entry is up, so every `<MetricSpark>` must pass an `empty-hint`. */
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

/** Each opening `<MetricSpark …>` tag, self-closing or paired, comments stripped. */
function sparkTags(source: string): string[] {
  return openingTags(templateRegion(source), 'MetricSpark')
}

describe('every chart call site states its empty hint', () => {
  it('finds the call sites, so a broken matcher cannot pass for free', () => {
    const total = vueFiles().reduce((sum, file) => sum + sparkTags(fs.readFileSync(file, 'utf8')).length, 0)
    expect(total).toBeGreaterThanOrEqual(5)
  })

  it('passes an empty hint on every one of them', () => {
    const offenders: string[] = []
    for (const file of vueFiles()) {
      for (const tag of sparkTags(fs.readFileSync(file, 'utf8'))) {
        if (!/(?<![\w.-]):?empty-hint=/.test(tag))
          offenders.push(path.basename(file))
      }
    }
    expect(offenders).toEqual([])
  })
})
