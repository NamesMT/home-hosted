import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { aroundEach, beforeAll, describe, expect, it } from 'vitest'
import { armRealNannySpawn, makeSupervisor, waitFor, withSupervisorScope } from '../support/supervisor-harness'

aroundEach(withSupervisorScope)
beforeAll(armRealNannySpawn)

describe('a secret environment at spawn', () => {
  it('overrides env and envFile, and a value that was not declared is not passed', async () => {
    const harness = await makeSupervisor([])
    const out = path.join(harness.dir, 'env.json')
    const secrets = harness.secrets
    secrets.setServerEnv('web', { FROM_SECRET: 'secret', SHARED: 'secret-wins', UNDECLARED: 'should-not-appear' })

    harness.store.addServer({
      id: 'web',
      command: process.execPath,
      args: ['-e', `require("node:fs").writeFileSync(process.env.OUT, JSON.stringify({
        fromEnv: process.env.FROM_ENV, fromFile: process.env.FROM_FILE,
        fromSecret: process.env.FROM_SECRET, shared: process.env.SHARED,
        undeclared: process.env.UNDECLARED ?? null,
      }))`],
      env: { OUT: out, FROM_ENV: 'config', SHARED: 'from-env' },
      secretEnv: ['FROM_SECRET', 'SHARED'],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
    } as never)

    await harness.supervisor.start('web')
    await waitFor(() => fs.existsSync(out))
    const seen = JSON.parse(fs.readFileSync(out, 'utf8')) as Record<string, string | null>

    expect(seen.fromEnv, 'a config value still arrives when it is not overridden').toBe('config')
    expect(seen.fromSecret, 'a declared secret reaches the child').toBe('secret')
    expect(seen.shared, 'the secret wins over config `env`').toBe('secret-wins')
    expect(seen.undeclared, 'an undeclared value is not passed').toBeNull()
  })

  it('beats an envFile line for the same name', async () => {
    const harness = await makeSupervisor([])
    const out = path.join(harness.dir, 'env.json')
    const envFile = path.join(harness.dir, '.env')
    fs.writeFileSync(envFile, 'SHARED=from-file\nFILE_ONLY=file\n')
    harness.secrets.setServerEnv('web', { SHARED: 'secret' })

    harness.store.addServer({
      id: 'web',
      command: process.execPath,
      args: ['-e', `require("node:fs").writeFileSync(process.env.OUT, JSON.stringify({ shared: process.env.SHARED, fileOnly: process.env.FILE_ONLY }))`],
      env: { OUT: out },
      envFile,
      secretEnv: ['SHARED'],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
    } as never)

    await harness.supervisor.start('web')
    await waitFor(() => fs.existsSync(out))
    const seen = JSON.parse(fs.readFileSync(out, 'utf8')) as Record<string, string>

    expect(seen.shared, 'the secret is the most specific statement').toBe('secret')
    expect(seen.fileOnly).toBe('file')
  })

  it('never writes a value into the entry log', async () => {
    const harness = await makeSupervisor([])
    harness.secrets.setServerEnv('web', { API_TOKEN: 'sk-do-not-log-this-value' })

    harness.store.addServer({
      id: 'web',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      env: {},
      secretEnv: ['API_TOKEN'],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
    } as never)

    await harness.supervisor.start('web')
    await waitFor(async () => harness.supervisor.views().find(entry => entry.id === 'web')?.status === 'running')
    await harness.supervisor.stop('web')

    const text = harness.supervisor.logLines('web').map(line => line.text).join('\n')
    expect(text, 'the log is served over the API and quoted into chat').not.toContain('sk-do-not-log-this-value')
    expect(text).toContain('start:')
  })

  it.each([false, true])('records a start with the arguments as declared, not filled in (persistent: %s)', async (persistent) => {
    const harness = await makeSupervisor([])
    const envFile = path.join(harness.dir, '.env')
    fs.writeFileSync(envFile, 'API_TOKEN=sk-do-not-record-this-value\n')
    harness.store.addServer({
      id: 'web',
      command: process.execPath,
      // eslint-disable-next-line no-template-curly-in-string
      args: ['-e', 'setInterval(() => {}, 1000)', '${API_TOKEN}'],
      envFile,
      persistent,
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
    } as never)

    await harness.supervisor.start('web')
    const started = harness.supervisor.views().find(entry => entry.id === 'web')!.history.events.find(event => event.type === 'start')
    await harness.supervisor.stop('web')

    expect(started?.detail, 'history is served over the API and kept for months').not.toContain('sk-do-not-record')
    // eslint-disable-next-line no-template-curly-in-string
    expect(started?.detail).toContain('${API_TOKEN}')
  })
})
