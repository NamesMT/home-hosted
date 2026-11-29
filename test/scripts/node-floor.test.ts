import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/** The floor is a literal in the entry point (no `fs` before the runtime check), so it can drift from `engines`. */
describe('the Node floor is enforced and not just declared', () => {
  it('declares the same major in package.json#engines and in the entry point', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      engines?: { node?: string }
    }
    const declared = /(\d+)/.exec(pkg.engines?.node ?? '')?.[1]
    expect(declared, 'package.json#engines.node must name a minimum version').toBeTruthy()

    const entry = readFileSync(new URL('../../bin/home-hosted.mjs', import.meta.url), 'utf8')
    const enforced = /const REQUIRED_MAJOR = (\d+)/.exec(entry)?.[1]
    expect(enforced, 'bin/home-hosted.mjs must enforce a major version').toBeTruthy()

    expect(
      enforced,
      `the entry point refuses below Node ${enforced} while package.json declares ${pkg.engines?.node} — the two must agree`,
    ).toBe(declared)
  })

  it('refuses before it spawns anything, so an old runtime never sees a confusing error', () => {
    const entry = readFileSync(new URL('../../bin/home-hosted.mjs', import.meta.url), 'utf8')
    // The check must precede the `spawn`, or the child fails with the error the guard exists to replace.
    const check = entry.indexOf('REQUIRED_MAJOR')
    const spawn = entry.indexOf('spawn(process.execPath')
    expect(check, 'the version check must be in the entry point').toBeGreaterThan(-1)
    expect(spawn, 'the entry point must still spawn the CLI').toBeGreaterThan(-1)
    expect(check, 'the version check must run before the child is spawned').toBeLessThan(spawn)
  })

  it('keeps the guard honest about the current runtime, which passes it', () => {
    const entry = readFileSync(new URL('../../bin/home-hosted.mjs', import.meta.url), 'utf8')
    const required = Number(/const REQUIRED_MAJOR = (\d+)/.exec(entry)?.[1])
    const running = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10)
    expect(running, `this suite runs on Node ${process.versions.node}, below the floor it asserts`).toBeGreaterThanOrEqual(required)
  })
})
