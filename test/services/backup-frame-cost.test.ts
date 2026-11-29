import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * getState() runs every frame, so this pins that view() never reads secrets or stats archives.
 * Scans named function bodies, not the file: backups.ts legitimately contains all three calls.
 */
const root = path.resolve(import.meta.dirname, '..', '..')

function source(relative: string): string {
  return readFileSync(path.join(root, relative), 'utf8').replaceAll('\r\n', '\n')
}

function bodyOf(text: string, name: string): string {
  const asFunction = text.indexOf(`function ${name}(`)
  const asMethod = text.search(new RegExp(`^  (?:private |public |protected )?${name}\\(`, 'm'))
  const method = asFunction === -1 ? asMethod : asFunction
  expect(method, `${name} not found — the scan is stale`).toBeGreaterThan(-1)

  const rest = text.slice(method)
  const open = rest.indexOf('{')
  let depth = 0
  for (let i = open; i < rest.length; i++) {
    if (rest[i] === '{') {
      depth++
    }
    else if (rest[i] === '}') {
      depth--
      if (depth === 0)
        return rest.slice(open, i + 1)
    }
  }
  throw new Error(`unbalanced body for ${name}`)
}

describe('the frame builder never builds the backup selection model', () => {
  it('getState() does not call selection(), entries() or list()', () => {
    const text = source('src/services/panel.ts')
    for (const name of ['getState', 'publishState', 'stateSignature']) {
      const body = bodyOf(text, name)
      expect(body, `${name} must not build the backup selection model`).not.toMatch(/\.selection\(\)/)
      expect(body, `${name} must not read backup entries`).not.toMatch(/backups\.entries/)
      expect(body, `${name} must not stat the archive directory`).not.toMatch(/backups\.files/)
    }
  })

  it('backupService.view() returns the policy only', () => {
    const text = source('src/services/backups.ts')
    const body = bodyOf(text, 'view')
    expect(body, 'view() must not read the workspace secrets files').not.toMatch(/this\.entries\(/)
    expect(body, 'view() must not stat every archive').not.toMatch(/this\.list\(/)
  })

  it('the dedicated selection() is where both halves live', () => {
    const body = bodyOf(source('src/services/backups.ts'), 'selection')
    expect(body).toMatch(/this\.entries\(/)
    expect(body).toMatch(/this\.list\(/)
  })
})
