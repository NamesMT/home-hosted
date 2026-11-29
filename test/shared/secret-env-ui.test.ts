import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * A source scan, because a component can only be mounted from its own UI's tests;
 * the behaviour is covered in uis/stock/test/secret-env-block.test.ts.
 */
const root = fileURLToPath(new URL('../..', import.meta.url))

describe('the secret block in both UIs', () => {
  it.each([
    ['stock', 'uis/stock/src/components/server/SecretEnvBlock.vue'],
    ['noc-console', 'uis/noc-console/src/components/SecretEnvBlock.vue'],
  ])('%s masks every input and never renders a value', (_name, file) => {
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    expect(source).toContain('type="password"')
    expect(source).not.toContain('secretEnvValues')
    expect(source).toContain('setServerSecrets')
  })
})
