import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import { buildPatch, flattenFields, parseValue, repeatedFlag, validatePatch } from '#src/cli/patch-args'
import { SERVER_MERGE_KEYS } from '#src/config/patch'
import { serverPatchSchema } from '#src/shared/contracts'

describe('repeatedFlag', () => {
  it('collects every occurrence in either spelling, and stops at `--`', () => {
    expect(repeatedFlag(['web', '--set', 'a=1', '--set=b=2', '--', '--set', 'c=3'], 'set')).toEqual(['a=1', 'b=2'])
  })
})

describe('parseValue', () => {
  it('parses what reads as JSON and keeps everything else as text', () => {
    expect(parseValue('8080')).toBe(8080)
    expect(parseValue('true')).toBe(true)
    expect(parseValue('null')).toBeNull()
    expect(parseValue('["a","b"]')).toEqual(['a', 'b'])
    expect(parseValue('{"x":1}')).toEqual({ x: 1 })
    expect(parseValue('"8080"')).toBe('8080')
    expect(parseValue('production')).toBe('production')
    expect(parseValue('/healthz')).toBe('/healthz')
    expect(parseValue('[not json')).toBe('[not json')
  })
})

describe('buildPatch', () => {
  const current = { env: { PORT: '1', DEBUG: 'true' }, health: { http: { path: '/old' } }, args: ['a'] }
  const build = (set: string[], unset: string[] = [], patch?: string, read?: (source: string) => string) =>
    buildPatch({ set, unset, ...(patch === undefined ? {} : { patch }) }, { current, mergeKeys: SERVER_MERGE_KEYS, ...(read === undefined ? {} : { read }) })

  it('keeps the siblings of a key inside a field the API replaces whole', () => {
    expect(build(['env.PORT=2'], ['env.DEBUG'])).toMatchObject({ patch: { env: { PORT: 2 } } })
    expect(build(['env.NEW=x'])).toMatchObject({ patch: { env: { PORT: '1', DEBUG: 'true', NEW: 'x' } } })
  })

  it('sends a key of a merged group alone, and clears one with null', () => {
    expect(build(['health.http.path=/new'])).toMatchObject({ patch: { health: { http: { path: '/new' } } } })
    expect(build([], ['health.http.path'])).toMatchObject({ patch: { health: { http: { path: null } } } })
    expect(build([], ['label'])).toMatchObject({ patch: { label: null } })
  })

  it('refuses a key that is not dotted words, a value under a scalar, and clearing a key that is not there', () => {
    expect(build(['no-equals'])).toMatchObject({ error: expect.stringContaining('key=value') })
    expect(build(['args.x=1'])).toMatchObject({ error: expect.stringContaining('"args" is a list') })
    expect(build([], ['env.NOPE'])).toMatchObject({ error: expect.stringContaining('no such key') })
  })

  it('reads --patch as a JSON object and applies --set over it', () => {
    const built = build(['port=9'], [], 'p.json', () => '{"port":1,"autostart":true}')
    expect(built).toMatchObject({ patch: { port: 9, autostart: true } })
    expect(build([], [], 'p.json', () => '[1]')).toMatchObject({ error: expect.stringContaining('JSON object') })
  })
})

describe('validatePatch', () => {
  it('retries a JSON-looking value as the text it was typed as, where the schema wants text', () => {
    const built = buildPatch({ set: ['env.PORT=8080', 'port=8080'], unset: [] })
    if ('error' in built)
      throw new Error(built.error)
    expect(validatePatch(serverPatchSchema, built)).toEqual({ value: { env: { PORT: '8080' }, port: 8080 } })
  })

  it('reports the schema\'s own words for a value no retry can fix', () => {
    const built = buildPatch({ set: ['port=web'], unset: [] })
    if ('error' in built)
      throw new Error(built.error)
    const result = validatePatch(serverPatchSchema, built)
    expect(result).toMatchObject({ error: expect.stringContaining('port') })
    expect(type.errors).toBeDefined()
  })
})

describe('flattenFields', () => {
  it('keys a group\'s fields the way --set takes them', () => {
    expect(flattenFields({ port: 1, env: { A: 'x' }, args: ['a'], health: { http: { path: '/' } }, empty: {} }))
      .toEqual([['port', '1'], ['env.A', 'x'], ['args', '["a"]'], ['health.http.path', '/'], ['empty', '{}']])
  })
})
