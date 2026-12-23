import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../helpers/strip-comments'
import { uiNames } from '../support/uis'

const root = process.cwd()
const dir = path.join(root, 'uis', 'shared')

function filesUnder(from: string): string[] {
  return fs.readdirSync(from, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && /\.(?:ts|vue)$/.test(entry.name))
    .map(entry => path.join(entry.parentPath, entry.name))
}
const code = (file: string): string => stripComments(fs.readFileSync(file, 'utf8'), path.basename(file))

describe('uis/shared', () => {
  const modules = filesUnder(dir).filter(file => !file.endsWith('.test.ts'))

  it('is not taken for a UI by the scripts, which look for these files', () => {
    expect(uiNames()).not.toContain('shared')
    for (const file of ['vite.config.ts', 'tsconfig.json', 'dist'])
      expect(fs.existsSync(path.join(dir, file)), file).toBe(false)
  })

  it('imports nothing from a UI, whose `@/` would resolve to a different file in each', () => {
    expect(modules.length).toBeGreaterThan(5)
    for (const file of modules)
      expect(code(file), path.basename(file)).not.toMatch(/from '(?:@\/|@server\/|\.\.\/)/)
  })

  it('is used by every UI, or it belongs in the one that needs it', () => {
    for (const ui of uiNames()) {
      const source = filesUnder(path.join(root, 'uis', ui, 'src')).map(code).join('\n')
      for (const file of modules)
        expect(source, `${ui} does not use ${path.basename(file)}`).toContain(`'@ui-shared/${path.basename(file, '.ts')}'`)
    }
  })

  it('stays out of the panel, which must not depend on Vue', () => {
    for (const file of filesUnder(path.join(root, 'src')))
      expect(code(file), path.relative(root, file)).not.toMatch(/from '(?:vue|vue-router|@ui-shared\/[^']*|[^']*uis\/shared[^']*)'/)
  })
})
