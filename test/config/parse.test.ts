import { describe, expect, it } from 'vitest'
import { parseServersFile } from '#src/config/parse'
import { configObject } from '../support/config-fixture'

function parse(servers: unknown[]): { errors: string[], warnings: string[] } {
  return parseServersFile(configObject({ servers }), {})
}

describe('cross-field validation', () => {
  it('warns when a HEAD probe is asked to check a body it cannot see', () => {
    const { errors, warnings } = parse([{
      id: 'app',
      command: 'node',
      health: { mode: 'http', http: { method: 'HEAD', expectBody: 'ready' } },
    }])

    expect(errors).toEqual([])
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('"app"')
    expect(warnings[0]).toContain('HEAD')
    expect(warnings[0]).toContain('ignored')
  })

  it('says nothing for the combinations that work', () => {
    const cases = [
      { mode: 'http', http: { method: 'GET', expectBody: 'ready' } },
      { mode: 'http', http: { method: 'HEAD', expectBody: '' } },
      { mode: 'port', http: { method: 'HEAD', expectBody: 'ready' } },
    ]
    for (const health of cases) {
      const { warnings } = parse([{ id: 'app', command: 'node', health }])
      expect(warnings, JSON.stringify(health)).toEqual([])
    }
  })
})

describe('dependency validation', () => {
  it('reports a dependency on an id that is not in the file', () => {
    const { errors, warnings } = parse([{ id: 'app', command: 'node', dependsOn: ['ghost'] }])

    expect(warnings).toEqual(['"app" depends on unknown server "ghost"'])
    expect(errors).toEqual([])
  })

  it('reports a server that depends on itself', () => {
    const { warnings } = parse([{ id: 'solo', command: 'node', dependsOn: ['solo'] }])

    expect(warnings).toContain('"solo" depends on itself')
  })

  it('reports a cycle, and finds one that is not the first component', () => {
    // A clean pair first, so the walk must keep going past a settled component.
    const { warnings } = parse([
      { id: 'app', command: 'node', dependsOn: ['db'] },
      { id: 'db', command: 'node' },
      { id: 'x', command: 'node', dependsOn: ['y'] },
      { id: 'y', command: 'node', dependsOn: ['x'] },
    ])

    expect(warnings.filter(warning => warning.startsWith('dependency cycle'))).toHaveLength(1)
    expect(warnings.some(warning => warning.includes('"x"') || warning.includes('"y"'))).toBe(true)
  })

  it('reports a three-node cycle, once', () => {
    const { warnings } = parse([
      { id: 'a', command: 'node', dependsOn: ['b'] },
      { id: 'b', command: 'node', dependsOn: ['c'] },
      { id: 'c', command: 'node', dependsOn: ['a'] },
    ])

    expect(warnings.filter(warning => warning.startsWith('dependency cycle'))).toHaveLength(1)
  })

  it('warns when two entries declare the same port', () => {
    const { errors, warnings } = parse([
      { id: 'web', command: 'node', port: 7601 },
      { id: 'api', command: 'node', port: 7601 },
    ])

    expect(warnings.filter(warning => warning.includes('7601'))).toEqual([
      'port 7601 is declared by "web", "api" — only one can bind it',
    ])
    expect(errors).toEqual([])
  })

  it('says nothing about a shared port when one of the entries is disabled', () => {
    const { warnings } = parse([
      { id: 'web', command: 'node', port: 7602 },
      { id: 'api', command: 'node', port: 7602, enabled: false },
    ])
    expect(warnings.filter(warning => warning.includes('7602'))).toEqual([])
  })

  it('says nothing about a well-formed graph, including a diamond', () => {
    const { errors, warnings } = parse([
      { id: 'top', command: 'node', dependsOn: ['left', 'right'] },
      { id: 'left', command: 'node', dependsOn: ['base'] },
      { id: 'right', command: 'node', dependsOn: ['base'] },
      { id: 'base', command: 'node' },
    ])

    expect(warnings).toEqual([])
    expect(errors).toEqual([])
  })
})
