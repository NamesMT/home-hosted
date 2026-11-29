import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { cssRules, templateRegion } from '../../../test/helpers/strip-comments'

/**
 * The template compiler trims whitespace at a tag boundary, so `<span> {{ x }}</span>` glues to its neighbour.
 * A source scan: happy-dom has no layout, and a mount reads only the markup.
 */
const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const srcDir = path.join(root, 'src')
const styles = fs.readFileSync(path.join(srcDir, 'styles.css'), 'utf8')

/** Every `.vue` under `src/`, template region only. */
function templates(): Array<{ file: string, body: string }> {
  const files: string[] = []
  for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.vue'))
      files.push(path.join(entry.parentPath, entry.name))
  }
  return files.sort().map(file => ({ file: path.relative(root, file), body: templateRegion(fs.readFileSync(file, 'utf8')) }))
}

/** A `<span>` holding only a leading space and a mustache: exactly the gap the compiler drops. */
const LEADING_SPACE_INTERPOLATION = /<span\b[^>]*>[ \t]+\{\{[^}]*\}\}<\/span>/g

describe('a label set beside a row’s identity is spaced by layout, not by a template space', () => {
  it('never relies on a leading space inside a tag to separate two inline elements', () => {
    const offenders: string[] = []
    for (const { file, body } of templates()) {
      for (const match of body.matchAll(LEADING_SPACE_INTERPOLATION))
        offenders.push(`${file}: ${match[0].replace(/\s+/g, ' ').slice(0, 80)}`)
    }
    expect(offenders, 'use the .label utility (or a margin) for the gap').toEqual([])
  })

  it('ships the .label utility the cells use', () => {
    const rule = cssRules(styles).find(entry => entry.selectors.includes('.label:not(.chip)'))
    expect(rule, 'the .label utility must exist').toBeDefined()
    expect(rule!.body).toMatch(/margin-left:\s*[\d.]+rem/)
  })

  it('gives a badge inside a field label the same gap', () => {
    const rule = cssRules(styles).find(entry => entry.selectors.includes('.field__label .label'))
    expect(rule, 'a secret name and its state badge share a .field__label').toBeDefined()
    expect(rule!.body).toMatch(/margin-left:\s*[\d.]+rem/)
  })

  /** The four cells that had the defect name the utility, so dropping the class is caught. */
  it.each([
    ['components/ServerList.vue', 'server.config.label'],
    ['views/JobsView.vue', 'job.label'],
    ['components/AccountsSection.vue', 'account.label'],
    ['components/SecretEnvBlock.vue', '— not set'],
    ['components/JobSecretEnvBlock.vue', '— not set'],
  ])('%s spaces %s', (file, needle) => {
    const source = fs.readFileSync(path.join(srcDir, file), 'utf8')
    const line = source.split('\n').find(entry => entry.includes(needle) && entry.includes('<span'))
    expect(line, `${file} must still render ${needle}`).toBeDefined()
    expect(line, `${file} must space ${needle} with .label`).toMatch(/class="[^"]*\blabel\b/)
  })
})
