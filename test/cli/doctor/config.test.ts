import type { ConfigFile } from '#src/cli/doctor/config'
import { describe, expect, it } from 'vitest'
import { configFileFindings, jobFileFindings, unknownIdFindings } from '#src/cli/doctor/config'
import { ddnsConfigSchema } from '#src/shared/contracts'

const file = (over: Partial<ConfigFile>): ConfigFile => ({ label: 'settings.json', path: '/h/.hh/settings.json', error: null, warnings: [], pendingMigrations: 0, ...over })

describe('the config checks', () => {
  it('reports an unusable file, pending migrations and each warning', () => {
    const found = configFileFindings([
      file({ error: 'control.port must be a number (was "s3cr3t")' }),
      file({ label: 'workspaces.json', error: 'config schema 1 needs 2 migrations before this release can use it', pendingMigrations: 2 }),
      file({ label: 'workspace media', workspace: 'media', warnings: ['carries 1 unrecognized key(s)'] }),
    ])
    expect(found.map(entry => entry.status)).toEqual(['problem', 'problem', 'warning'])
    expect(configFileFindings([file({ error: 'config schema 1 needs 1 migration before this release can use it; servers must be an array', pendingMigrations: 1 })])).toHaveLength(2)
    expect(found[0]!.detail).not.toContain('s3cr3t')
    expect(found[1]!.fix).toContain('migrate')
    expect(found[2]).toMatchObject({ workspace: 'media', detail: 'carries 1 unrecognized key(s)' })
  })

  it('passes clean files', () => {
    expect(configFileFindings([file({})])).toMatchObject([{ status: 'ok' }])
  })

  it('reports an unreadable jobs file and a job that cannot run', () => {
    const found = jobFileFindings([
      { id: 'default', path: 'a', jobs: { entries: [], fileError: 'not readable' } },
      { id: 'media', path: 'b', jobs: { entries: [{ ok: false, id: 'nightly', problem: 'bad cron', raw: {} }], fileError: null } },
    ])
    expect(found.map(entry => [entry.status, entry.workspace])).toEqual([['problem', 'default'], ['problem', 'media']])
    expect(found[1]!.title).toContain('media/nightly')
  })

  it('names a DNS provider, account or backup item that does not exist', () => {
    const ddns = ddnsConfigSchema.assert({
      accounts: [{ id: 'old', provider: 'gone-dns' }],
      domains: [{ host: 'a.example.com', account: 'nobody' }],
    })
    const found = unknownIdFindings([{ id: 'default', ddns }], ['workspace:removed'])
    expect(found.map(entry => entry.status)).toEqual(['warning', 'warning', 'warning'])
    expect(found.map(entry => entry.detail)).toEqual(['provider "gone-dns"', 'account "nobody"', 'workspace:removed'])
    expect(unknownIdFindings([], [])).toMatchObject([{ status: 'ok' }])
  })
})
