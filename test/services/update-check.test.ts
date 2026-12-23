import type { StubRegistry } from '../support/stub-registry'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { UpdateCheckService } from '#src/services/update-check'
import { manifest, stubRegistry } from '../support/stub-registry'

const HOUR = 3_600_000
const T0 = 1_800_000_000_000

let dir: string
let file: string
let registry: StubRegistry
let enabled: boolean

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-update-'))
  file = path.join(dir, 'update-check.json')
  registry = await stubRegistry()
  enabled = true
})
afterEach(async () => {
  await registry.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

function service(overrides: Partial<ConstructorParameters<typeof UpdateCheckService>[0]> = {}): UpdateCheckService {
  return new UpdateCheckService({ enabled: () => enabled, file, running: '0.24.0', url: registry.url, random: () => 0.5, ...overrides })
}

describe('the update check', () => {
  it('sends nothing, writes nothing and shows nothing while it is off', async () => {
    enabled = false
    const updates = service()
    await updates.tick(T0)
    expect(registry.requests).toEqual([])
    expect(fs.existsSync(file)).toBe(false)
    expect(updates.view).toBeUndefined()
  })

  it('reports a newer release, its link and what to do', async () => {
    registry.answer(manifest('0.25.0', { upgradeNotes: { '0.24.0': ['old'], '0.25.0': ['Run `home-hosted migrate`.'] } }))
    const updates = service()
    await updates.tick(T0)
    expect(updates.view).toEqual({
      available: true,
      latest: '0.25.0',
      releaseUrl: 'https://github.com/NamesMT/home-hosted/releases/tag/v0.25.0',
      checkedAt: T0,
      error: null,
      notes: [{ version: '0.25.0', text: 'Run `home-hosted migrate`.' }],
      notesOmitted: 0,
    })
  })

  it('identifies neither the machine nor the panel', async () => {
    await service({ running: '0.24.0' }).tick(T0)
    const [request] = registry.requests
    expect(request).toMatchObject({ method: 'GET', url: '/home-hosted/latest' })
    expect(request?.headers['user-agent']).toBe('node')
    expect(Object.keys(request!.headers).sort()).toEqual(['accept', 'accept-encoding', 'accept-language', 'connection', 'host', 'sec-fetch-mode', 'user-agent'])
    expect(JSON.stringify(request)).not.toContain('0.24.0')
  })

  it('asks about once a day, with jitter', async () => {
    for (const [random, hours] of [[0, 20], [0.5, 24], [0.999999, 28]] as const) {
      fs.rmSync(file, { force: true })
      const updates = service({ random: () => random })
      await updates.tick(T0)
      const before = registry.requests.length
      await updates.tick(T0 + hours * HOUR - 60_000)
      expect(registry.requests, `asked before ${hours} h`).toHaveLength(before)
      await updates.tick(T0 + hours * HOUR)
      expect(registry.requests, `did not ask after ${hours} h`).toHaveLength(before + 1)
    }
  })

  it('does not ask again after a restart, and still knows the answer', async () => {
    await service().tick(T0)
    const restarted = service()
    expect(restarted.view).toMatchObject({ available: true, latest: '0.25.0' })
    await restarted.tick(T0 + HOUR)
    expect(registry.requests).toHaveLength(1)
    // The upgrade itself clears the notice, without a request.
    expect(service({ running: '0.25.0' }).view?.available).toBe(false)
  })

  it('asks again when the clock moved back, or the cache is unusable', async () => {
    await service().tick(T0)
    await service().tick(T0 - 30 * 24 * HOUR)
    expect(registry.requests).toHaveLength(2)
    fs.writeFileSync(file, '{ "nextAt": "soon"')
    await service().tick(T0)
    expect(registry.requests).toHaveLength(3)
  })

  it('keeps the last answer through a failure, and waits a day before trying again', async () => {
    const updates = service()
    await updates.tick(T0)
    registry.answer((_request, response) => {
      response.statusCode = 503
      response.end('<b>down</b>')
    })
    await updates.tick(T0 + 25 * HOUR)
    expect(updates.view).toMatchObject({ available: true, latest: '0.25.0', checkedAt: T0, error: 'the npm registry answered HTTP 503' })
    await updates.tick(T0 + 26 * HOUR)
    expect(registry.requests).toHaveLength(2)
  })

  it.each<[string, Parameters<StubRegistry['answer']>[0], RegExp]>([
    ['a silent registry', () => {}, /did not answer within 0\.2s/],
    ['a stalled body', (_q, r) => { r.write('{') }, /did not answer within 0\.2s/],
    ['an oversized answer', (_q, r) => { r.end(JSON.stringify({ name: 'home-hosted', version: '9.0.0', pad: 'x'.repeat(300 * 1024) })) }, /more than 256 KB/],
    ['a small answer that decompresses past the limit', (_q, r) => {
      r.setHeader('content-encoding', 'gzip')
      r.end(gzipSync(JSON.stringify({ name: 'home-hosted', version: '9.0.0', pad: 'x'.repeat(300 * 1024) })))
    }, /more than 256 KB/],
    ['a redirect', (_q, r) => {
      r.writeHead(302, { location: '/elsewhere' })
      r.end()
    }, /could not reach/],
    ['text that is not JSON', (_q, r) => { r.end('<html>') }, /cannot read/],
    ['another package', (_q, r) => { r.end(JSON.stringify({ name: 'other', version: '9.0.0' })) }, /cannot read/],
    ['a version that is not one', manifest('9.0.0; rm -rf'), /cannot read/],
  ])('takes %s as a quiet failure', async (_name, handler, message) => {
    registry.answer(handler)
    const updates = service({ timeoutMs: 200 })
    await updates.tick(T0)
    expect(updates.view).toMatchObject({ available: false, latest: null, checkedAt: null })
    expect(updates.view?.error).toMatch(message)
    expect(registry.requests).toHaveLength(1)
  })

  it('offers no prerelease and no downgrade', async () => {
    for (const version of ['0.25.0-rc.1', '0.23.0', '0.24.0']) {
      fs.rmSync(file, { force: true })
      registry.answer(manifest(version))
      const updates = service()
      await updates.tick(T0)
      expect(updates.view, version).toMatchObject({ available: false, error: null, checkedAt: T0 })
    }
  })

  it('runs one check at a time, and drops the answer when switched off meanwhile', async () => {
    let release = (): void => {}
    registry.answer((request, response) => { release = () => manifest('0.25.0')(request, response) })
    const updates = service()
    const running = updates.tick(T0)
    await updates.tick(T0 + 1000)
    await expect.poll(() => registry.requests.length).toBe(1)
    enabled = false
    await updates.tick(T0 + 2000)
    release()
    await running
    expect(fs.existsSync(file)).toBe(false)
    enabled = true
    expect(updates.view?.checkedAt).toBeNull()
  })
})
