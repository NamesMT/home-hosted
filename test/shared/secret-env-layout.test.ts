import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

/**
 * A source scan: an ordering defect across template regions passes a mounted test.
 * noc-console's order is data (`FORM_LAYOUT`), covered by its server-form-fields.test.ts.
 */
const root = process.cwd()

describe('the jobs sheet puts the secret names and their values together', () => {
  const source = fs.readFileSync(path.join(root, 'uis/stock/src/views/JobsView.vue'), 'utf8')

  it('renders the names and the value boxes in one group, boxes after names', () => {
    const names = source.indexOf('v-model="form.secretEnv"')
    const block = source.indexOf('<JobSecretEnvBlock')
    expect(names, 'the secret names field must exist').toBeGreaterThan(-1)
    expect(block, 'the value block must be rendered').toBeGreaterThan(-1)
    expect(block, 'the boxes belong under the names that declare them').toBeGreaterThan(names)

    const groupStart = source.lastIndexOf('<FieldGroup', names)
    const groupEnd = source.indexOf('</FieldGroup>', names)
    expect(groupStart, 'the names belong in a FieldGroup').toBeGreaterThan(-1)
    expect(block, 'the block must be inside the group, not after it').toBeLessThan(groupEnd)
  })

  it('feeds the block the live draft and the stored declaration separately', () => {
    expect(source).toContain(':declared="draftSecretNames"')
    expect(source).toContain(':saved-declared="savedSecretNames"')
    expect(source).toContain(':set-names="setSecretNames"')
  })
})

describe.each([
  ['stock', 'uis/stock/src/components/server/ServerConfigEditor.vue'],
])('%s puts the secret names and their values together', (_ui, file) => {
  const source = fs.readFileSync(path.join(root, file), 'utf8')

  it('declares the names below Data envs', () => {
    const dataEnvs = source.indexOf('v-model="form.dataEnvs"')
    const names = source.indexOf('v-model="form.secretEnv"')
    expect(dataEnvs, 'the Data envs field must exist').toBeGreaterThan(-1)
    expect(names, 'the secret names field must exist').toBeGreaterThan(-1)
    expect(names, 'the names field belongs after Data envs').toBeGreaterThan(dataEnvs)
  })

  it('puts the value boxes directly after the names, in the same group', () => {
    const names = source.indexOf('v-model="form.secretEnv"')
    const block = source.indexOf('<SecretEnvBlock')
    expect(block, 'the value block must be rendered').toBeGreaterThan(-1)
    expect(block, 'the boxes belong under the names that declare them').toBeGreaterThan(names)

    const groupEnd = source.indexOf('</FieldGroup>', names)
    expect(block, 'the block must be inside the env group, not after it').toBeLessThan(groupEnd)
  })

  it('feeds the block the live draft, not the saved config', () => {
    expect(source).toContain(':declared="draftSecretNames"')
    expect(source).not.toMatch(/<SecretEnvBlock[\s\S]{0,400}:config="/)
  })
})
