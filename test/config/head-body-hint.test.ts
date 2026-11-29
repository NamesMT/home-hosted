import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseServersFile } from '#src/config/parse'
import { stockCopy } from '../helpers/stock-copy'
import { configObject } from '../support/config-fixture'

/** The UIs warn on the field itself; this pins their condition against the server's own rule. */
const root = fileURLToPath(new URL('../..', import.meta.url))

function serverWarns(method: string, expectBody: string): boolean {
  const { warnings } = parseServersFile(configObject({
    servers: [{ id: 'app', command: 'node', health: { mode: 'http', http: { method, expectBody } } }],
  }), {})
  return warnings.some(warning => warning.includes('requires a response body with method HEAD'))
}

describe('the HEAD/body rule', () => {
  it('fires for a HEAD with a body requirement, and not otherwise', () => {
    expect(serverWarns('HEAD', 'ready'), 'the rule itself').toBe(true)
    expect(serverWarns('GET', 'ready'), 'a GET body check works').toBe(false)
    expect(serverWarns('HEAD', ''), 'no requirement, nothing to skip').toBe(false)
  })

  it('warns when a certificate setting cannot apply', () => {
    const parse = (health: Record<string, unknown>): string[] =>
      parseServersFile(configObject({ servers: [{ id: 'app', command: 'node', health }] }), {}).warnings

    expect(parse({ mode: 'http', http: { scheme: 'http', allowInvalidCert: true } })
      .some(warning => warning.includes('no certificate to check'))).toBe(true)
    expect(parse({ mode: 'http', http: { scheme: 'https', allowInvalidCert: true } })
      .some(warning => warning.includes('no certificate to check')), 'over https it does apply').toBe(false)
    expect(parse({ mode: 'http', http: { scheme: 'http', allowInvalidCert: false } })
      .some(warning => warning.includes('no certificate to check')), 'nothing was asked for').toBe(false)
  })

  it('is mirrored by both UIs on the field where it is set', () => {
    const noc = fs.readFileSync(path.join(root, 'uis/noc-console/src/views/ServerConfigView.vue'), 'utf8')
    const stock = fs.readFileSync(path.join(root, 'uis/stock/src/components/server/LifecycleFields.vue'), 'utf8')

    for (const [name, source] of [['noc-console', noc], ['stock', stock]] as const) {
      expect(source, `${name} must react to HEAD`).toMatch(/httpMethod === 'HEAD'|http\.method === 'HEAD'/)
      expect(source, `${name} must react to a non-empty body requirement`).toMatch(/[Ee]xpectBody\.length > 0/)
    }

    expect(stockCopy('lifecycle.headBodyHint'), 'stock must say the check is ignored').toMatch(/ignored/i)
    expect(noc, 'noc-console keeps its own copy inline').toMatch(/ignored/i)
  })
})
