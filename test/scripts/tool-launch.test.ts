import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Node refuses to start a `.cmd` without a shell (`EINVAL`), and with one it joins the arguments unquoted.
 * So a script starts a tool as `node <its JS entry>`. A source check, because only Windows would fail.
 */
describe('the build scripts start their tools without a shell', () => {
  const dir = path.join(process.cwd(), 'scripts')
  const scripts = fs.readdirSync(dir).filter(name => name.endsWith('.mjs'))

  it.each(scripts)('%s', (name) => {
    const code = fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(line => !/^\s*(?:\/\/|\/?\*)/.test(line)).join('\n')
    expect(code).not.toMatch(/\.cmd\b/)
    expect(code).not.toMatch(/\bshell\s*:/)
  })
})
