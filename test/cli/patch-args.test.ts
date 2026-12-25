import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import { buildPatch, flattenFields, parseValue, repeatedFlag, validatePatch } from '#src/cli/patch-args'
import { SERVER_MERGE_KEYS } from '#src/config/patch'
import { serverPatchSchema } from '#src/shared/contracts'

describe('repeatedFlag', () => {
  it('collects every occurrence in either spelling, and stops at `--`', () => {
    expect(repeatedFlag(['web', '--set', 'a=1', '--set=b=2', '--', '--set', 'c=3'], 'set')).toEqual(['a=1', 'b=2'])
    expect(repeatedFlag(['web', '--set'], 'set'), 'a missing value is refused later, not skipped').toEqual([''])
    expect(repeatedFlag(['web', '--set', '--', 'node'], 'set')).toEqual([''])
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

  it('empties a whole list or map on --unset, and asks for a merged group\'s keys one by one', () => {
    expect(build([], ['env'])).toMatchObject({ patch: { env: {} } })
    expect(build([], ['args'])).toMatchObject({ patch: { args: [] } })
    expect(build([], ['health'])).toMatchObject({ error: expect.stringContaining('one by one') })
  })

  const steps = (deploySteps: string[], set: string[] = [], patch?: string, deploy?: unknown) =>
    buildPatch({ set, unset: [], deploySteps, ...(patch === undefined ? {} : { patch }) }, { current: { ...current, ...(deploy === undefined ? {} : { deploy }) }, mergeKeys: SERVER_MERGE_KEYS, read: () => patch! })

  it('takes one command line per --deploy-step, in order, beside the other deploy fields', () => {
    expect(steps(['git pull', 'sh -c "pnpm i && pnpm build"'], ['deploy.restart=false'])).toMatchObject({ patch: { deploy: { steps: [
      { command: 'git', args: ['pull'] },
      { command: 'sh', args: ['-c', 'pnpm i && pnpm build'] },
    ], restart: false } } })
    // The list is replaced, and the rest of a stored deploy stays.
    expect(steps(['make'], [], undefined, { steps: [{ command: 'old' }], restart: false, secretEnv: ['A'] })).toMatchObject({ patch: { deploy: { steps: [{ command: 'make', args: [] }], restart: false, secretEnv: ['A'] } } })
    expect(steps(['make'], [], '{"deploy":{"secretEnv":["A"]}}')).toMatchObject({ patch: { deploy: { steps: [{ command: 'make' }], secretEnv: ['A'] } } })
  })

  it('refuses a --deploy-step no shell would run as typed, and steps given twice', () => {
    for (const [line, reason] of [['', 'needs a command'], ['sh -c "x', 'never closed'], ['pnpm i && pnpm build', '"&&" would be an argument'], ['make > out.log', '">"'], ['NODE_ENV=production make', 'not a variable']] as const)
      expect(steps([line]), line).toMatchObject({ error: expect.stringContaining(reason) })
    expect(steps(['make'], ['deploy={"steps":[]}'])).toMatchObject({ error: expect.stringContaining('not both') })
    expect(steps(['make'], ['deploy.steps=[]'])).toMatchObject({ error: expect.stringContaining('not both') })
    expect(steps(['make'], [], '{"deploy":{"steps":[]}}')).toMatchObject({ error: expect.stringContaining('not both') })
  })

  it('never writes through an object\'s machinery', () => {
    for (const key of ['__proto__.x=1', '__proto__=1', 'env.constructor=x', 'prototype=1'])
      expect(build([key]), key).toMatchObject({ error: expect.stringContaining('is not a field') })
    expect(build([], [], 'p.json', () => '{"__proto__":{"x":1}}')).toMatchObject({ error: expect.stringContaining('is not a field') })
    expect(({} as Record<string, unknown>).x).toBeUndefined()
  })

  it('refuses a dotted key into a field whose current value cannot be read', () => {
    const built = buildPatch({ set: ['env.A=1', 'enabled=false'], unset: [] }, { current: null })
    expect(built).toMatchObject({ error: expect.stringContaining('cannot be read') })
    expect(buildPatch({ set: ['enabled=false'], unset: [] }, { current: null })).toMatchObject({ patch: { enabled: false } })
  })

  it('reads --patch as a JSON object and applies --set over it', () => {
    const built = build(['port=9'], [], 'p.json', () => '{"port":1,"autostart":true}')
    expect(built).toMatchObject({ patch: { port: 9, autostart: true } })
    expect(build([], [], 'p.json', () => '[1]')).toMatchObject({ error: expect.stringContaining('JSON object') })
  })
})

describe('validatePatch', () => {
  it('retries a JSON-looking value as the text it was typed as, where the schema wants text', async () => {
    const built = buildPatch({ set: ['env.PORT=8080', 'port=8080'], unset: [] })
    if ('error' in built)
      throw new Error(built.error)
    expect(await validatePatch(serverPatchSchema, built)).toEqual({ value: { env: { PORT: '8080' }, port: 8080 } })
  })

  it('keeps a number a number where the schema wants one, and reports its real problem', async () => {
    const built = buildPatch({ set: ['port=99999'], unset: [] })
    if ('error' in built)
      throw new Error(built.error)
    const result = await validatePatch(serverPatchSchema, built)
    expect(result).toMatchObject({ error: expect.stringContaining('port') })
    expect((result as { error: string }).error).not.toContain('was a string')
  })

  it('clears one key of a merged group with null', async () => {
    const built = buildPatch({ set: [], unset: ['health.http.path', 'restart.maxRetries'] }, { mergeKeys: SERVER_MERGE_KEYS })
    if ('error' in built)
      throw new Error(built.error)
    expect(await validatePatch(serverPatchSchema, built)).toEqual({ value: { health: { http: { path: null } }, restart: { maxRetries: null } } })
  })

  it('reports the schema\'s own words for a value no retry can fix', async () => {
    const built = buildPatch({ set: ['port=web'], unset: [] })
    if ('error' in built)
      throw new Error(built.error)
    const result = await validatePatch(serverPatchSchema, built)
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
