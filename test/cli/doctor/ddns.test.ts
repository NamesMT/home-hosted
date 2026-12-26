import type { DdnsStatus } from '#src/shared/contracts'
import { describe, expect, it } from 'vitest'
import { ddnsFindings } from '#src/cli/doctor/ddns'

const record = (state: string, message: string | null = null) => ({ host: `${state}.test.org`, account: 'cf', provider: 'cloudflare', type: 'A', ip: null, state, message, updatedAt: null })
const status = (...records: ReturnType<typeof record>[]) => ({ records }) as unknown as DdnsStatus

describe('the dynamic DNS check', () => {
  it('reports each record\'s last error', () => {
    const found = ddnsFindings([{ id: 'default', status: status(record('ok'), record('error', 'bad token')) }])
    expect(found).toMatchObject([{ status: 'problem', detail: 'bad token', workspace: 'default' }])
    expect(ddnsFindings([{ id: 'default', status: status(record('ok')) }])).toMatchObject([{ status: 'ok' }])
  })

  it('cannot tell with no panel, and says nothing where it is off', () => {
    expect(ddnsFindings([{ id: 'default' }])).toMatchObject([{ status: 'unchecked' }])
    expect(ddnsFindings([])).toEqual([])
  })
})
