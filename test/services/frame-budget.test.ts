import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/** Scans call sites rather than timing: a page-cached per-frame read costs microseconds and no timer sees it. */
const root = path.resolve(import.meta.dirname, '..', '..')

function source(relative: string): string {
  return fs.readFileSync(path.join(root, relative), 'utf8').replaceAll('\r\n', '\n')
}

function bodyOf(text: string, name: string): string {
  const asFunction = text.indexOf(`function ${name}(`)
  const asMethod = text.search(new RegExp(`^  (?:private |public |protected |async )*${name}\\(`, 'm'))
  const at = asFunction === -1 ? asMethod : asFunction
  expect(at, `${name} not found — the scan is stale`).toBeGreaterThan(-1)

  const rest = text.slice(at)
  const open = rest.indexOf('{')
  let depth = 0
  for (let index = open; index < rest.length; index += 1) {
    if (rest[index] === '{') {
      depth += 1
    }
    else if (rest[index] === '}') {
      depth -= 1
      if (depth === 0)
        return rest.slice(open, index + 1)
    }
  }
  return rest.slice(open)
}

const DISK_READ = /\b(readFileSync|readdirSync|statSync|existsSync|readFile|readdir|stat)\s*\(/

/** Synchronous forms only: execFile and spawn are async and are how the panel legitimately starts things. */
const SPAWN_SYNC = /\b(execFileSync|execSync|spawnSync)\s*\(/

describe('the state frame does no filesystem work', () => {
  it('getState, publishState and stateSignature neither read the disk nor spawn', () => {
    const text = source('src/services/panel.ts')
    for (const name of ['getState', 'publishState', 'stateSignature']) {
      const body = bodyOf(text, name)
      expect(body, `${name} must not read the disk`).not.toMatch(DISK_READ)
      expect(body, `${name} must not spawn a process synchronously — it blocks the whole frame`).not.toMatch(SPAWN_SYNC)
    }
  })

  it('the TLS and UI statuses the frame reads are cached', () => {
    const tls = source('src/services/tls.ts')
    const status = bodyOf(tls, 'status')
    expect(status, 'tls.status() must reuse a recent answer').toMatch(/statusCache|cache/)

    const ui = source('src/services/ui.ts')
    const uiStatus = bodyOf(ui, 'status')
    expect(uiStatus, 'ui.status() must reuse a recent answer').toMatch(/statusCache|cache/)
  })

  it('the scan sees real bodies, and the disk read it forbids does occur elsewhere', () => {
    const view = bodyOf(source('src/services/backups.ts'), 'view')
    expect(view.length, 'view() resolved to nothing — the scan is stale').toBeGreaterThan(50)
    expect(view, 'the per-frame view must stay policy-only').not.toMatch(DISK_READ)

    expect(source('src/services/backups.ts'), 'the read this test forbids must exist somewhere').toMatch(DISK_READ)
  })
})
