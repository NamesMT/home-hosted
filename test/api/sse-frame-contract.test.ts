import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { supervisorSources } from '../helpers/supervisor-source'

const root = fileURLToPath(new URL('../..', import.meta.url))
const SUPERVISOR = supervisorSources()

function publishBodies(type: string): string[] {
  return [...SUPERVISOR.matchAll(/publish\(\{([\s\S]{0,400}?)\}\)/g)]
    .map(m => m[1]!)
    .filter(body => new RegExp(`type:\\s*'${type}'`).test(body))
}

describe('server-scoped SSE frames', () => {
  it('always carry workspaceId in the code', () => {
    for (const type of ['log', 'server']) {
      const bodies = publishBodies(type)
      expect(bodies.length, `expected at least one '${type}' publish`).toBeGreaterThan(0)
      for (const body of bodies)
        expect(body.replace(/\s+/g, ' '), `a '${type}' frame without workspaceId`).toContain('workspaceId')
    }
  })

  it('and the UI contract names it in the frame table', () => {
    const doc = fs.readFileSync(path.join(root, 'docs/API.md'), 'utf8')
    for (const type of ['server', 'log']) {
      const row = doc.split('\n').find(line => line.startsWith(`| \`${type}\``))
      expect(row, `the '${type}' row must exist`).toBeDefined()
      expect(row, `the '${type}' row must show workspaceId`).toContain('workspaceId')
    }
  })
})
