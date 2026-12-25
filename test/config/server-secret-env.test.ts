import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { afterEach, describe, expect, it } from 'vitest'
import { SecretsStore } from '#src/config/secrets'
import { duplicateSecretEnvNames, serverPatchSchema, serverSchema } from '#src/shared/contracts'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function scratch(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-secretenv-'))
  dirs.push(dir)
  return dir
}

describe('secretEnv on the server schema', () => {
  it('accepts environment-variable names', () => {
    const entry = { id: 'web', command: 'node', secretEnv: ['DATABASE_URL', '_PRIVATE', 'A1'] }
    expect(serverSchema(entry) instanceof type.errors, 'valid names are accepted').toBe(false)
  })

  it.each([
    ['a name starting with a digit', ['1BAD']],
    ['a name with a dash', ['MY-VAR']],
    ['a name with a space', ['MY VAR']],
    ['an empty name', ['']],
    ['a name with an equals sign', ['A=B']],
  ])('refuses %s', (_what, names) => {
    expect(serverSchema({ id: 'web', command: 'node', secretEnv: names }) instanceof type.errors).toBe(true)
  })

  it('reports a duplicate name through the predicate, not the schema', () => {
    // A predicate, not a schema `narrow`: a narrow cannot render to JSON Schema for the OpenAPI document.
    expect(duplicateSecretEnvNames(['A', 'A', 'B'])).toEqual(['A'])
    expect(duplicateSecretEnvNames(['A', 'B'])).toEqual([])
    expect(() => serverSchema.toJsonSchema()).not.toThrow()
  })

  it('is optional, and absent by default', () => {
    const parsed = serverSchema({ id: 'web', command: 'node' })
    expect(parsed instanceof type.errors).toBe(false)
    expect((parsed as { secretEnv: string[] }).secretEnv).toEqual([])
  })

  it('is in the patch schema too, so the editor can change it', () => {
    expect(serverPatchSchema({ secretEnv: ['A'] }) instanceof type.errors).toBe(false)
    expect(serverPatchSchema({ secretEnv: ['1BAD'] }) instanceof type.errors).toBe(true)
  })
})

describe('the workspace store keeps the values out of the config', () => {
  it('stores values in the secrets file, keyed by server and name', async () => {
    const dir = await scratch()
    const store = new SecretsStore(path.join(dir, '.secrets.json'), undefined, 'workspace')
    store.setServerEnv('web', { DATABASE_URL: 'postgres://user:pw@db/app' })

    const raw = fs.readFileSync(path.join(dir, '.secrets.json'), 'utf8')
    expect(raw, 'the value is in the secrets file').toContain('postgres://user:pw@db/app')
    // Not on Windows: there is no POSIX mode, and `stat().mode` reports a synthetic 0666.
    if (process.platform !== 'win32')
      expect(fs.statSync(path.join(dir, '.secrets.json')).mode & 0o777).toBe(0o600)
  })

  it('reads them back, and reports which names have a value without the values', async () => {
    const dir = await scratch()
    const store = new SecretsStore(path.join(dir, '.secrets.json'), undefined, 'workspace')
    store.setServerEnv('web', { DATABASE_URL: 'secret-value', API_KEY: 'another' })

    expect(store.serverEnv('web')).toEqual({ DATABASE_URL: 'secret-value', API_KEY: 'another' })
    expect(store.serverEnvNames('web').sort()).toEqual(['API_KEY', 'DATABASE_URL'])
  })

  it('merges over the values of one server without touching another', async () => {
    const dir = await scratch()
    const store = new SecretsStore(path.join(dir, '.secrets.json'), undefined, 'workspace')
    store.setServerEnv('web', { A: '1' })
    store.setServerEnv('api', { B: '2' })
    store.setServerEnv('web', { C: '3' })

    expect(store.serverEnv('web')).toEqual({ A: '1', C: '3' })
    expect(store.serverEnv('api'), 'another server keeps its values').toEqual({ B: '2' })
  })

  it('deletes one name, and everything for a removed server', async () => {
    const dir = await scratch()
    const store = new SecretsStore(path.join(dir, '.secrets.json'), undefined, 'workspace')
    store.setServerEnv('web', { A: '1', B: '2' })
    store.unsetServerEnv('web', ['A'])
    expect(store.serverEnv('web')).toEqual({ B: '2' })

    store.forgetServerEnv('web')
    expect(store.serverEnv('web')).toEqual({})
  })

  it('keeps a job\'s values out of a server of the same id, and the other way round', async () => {
    const dir = await scratch()
    const store = new SecretsStore(path.join(dir, '.secrets.json'), undefined, 'workspace')
    store.setJobEnv('nightly', { DB_PASS: 'job-only' })

    expect(store.serverEnv('nightly'), 'a job value must not reach the server of that id').toEqual({})
    expect(store.jobEnv('nightly')).toEqual({ DB_PASS: 'job-only' })

    store.setServerEnv('nightly', { DB_PASS: 'server-only' })
    expect(store.jobEnv('nightly'), 'a server value must not reach the job').toEqual({ DB_PASS: 'job-only' })
    expect(store.serverEnv('nightly')).toEqual({ DB_PASS: 'server-only' })

    store.unsetJobEnv('nightly', ['DB_PASS'])
    expect(store.jobEnv('nightly')).toEqual({})
    expect(store.serverEnv('nightly'), 'clearing the job leaves the server alone').toEqual({ DB_PASS: 'server-only' })
  })

  it('refuses a name that is not an environment-variable name', async () => {
    const dir = await scratch()
    const store = new SecretsStore(path.join(dir, '.secrets.json'), undefined, 'workspace')
    expect(() => store.setServerEnv('web', { 'BAD-NAME': 'x' })).toThrow(/environment.variable name/)
  })

  it('keeps values out of a store of the other scope', async () => {
    const dir = await scratch()
    const globalStore = new SecretsStore(path.join(dir, '.control-secrets.json'), undefined, 'global')
    expect(globalStore.serverEnv('web')).toEqual({})
    expect(globalStore.jobEnv('nightly')).toEqual({})
    expect(() => globalStore.setServerEnv('web', { A: '1' })).toThrow(/workspace/)
    expect(() => globalStore.setJobEnv('nightly', { A: '1' })).toThrow(/workspace/)
  })
})

describe('the backup selection for a server\'s secrets', () => {
  it('offers one leaf per server that has values, under the workspace secrets item', async () => {
    const { secretParts } = await import('#src/config/secret-parts')
    const parts = secretParts('workspace', ['telegram', 'serverEnv'])
    const leaf = parts.find(part => part.key === 'serverEnv')
    expect(leaf, 'the workspace secrets item carries it').toBeDefined()
    expect(leaf!.fields).toEqual(['serverEnv'])
  })

  it('carries the values into an archive, and a restore writes them back', async () => {
    const { pickSecrets, parseSecrets, mergeSecrets } = await import('#src/config/secret-parts')
    const source = { serverEnv: { web: { A: '1' }, api: { B: '2' } }, telegram: { tg: 'tok' } }

    const picked = pickSecrets(source, ['serverEnv'])
    expect(picked, 'the leaf is captured').not.toBeNull()
    expect(JSON.parse(picked!)).toEqual({ serverEnv: source.serverEnv })

    const restored = mergeSecrets(
      parseSecrets(JSON.stringify({ serverEnv: { stale: { OLD: 'x' } }, telegram: { tg: 'live' } })),
      JSON.parse(picked!) as Record<string, unknown>,
      ['serverEnv'],
    )
    expect(restored.serverEnv, 'the archive\'s servers replace the live set').toEqual(source.serverEnv)
    expect(restored.telegram, 'and a field the archive did not carry is left alone').toEqual({ tg: 'live' })
  })
})
