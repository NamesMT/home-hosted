import process from 'node:process'
import { aroundEach, describe, expect, it } from 'vitest'
import { makeSupervisor, waitFor, withSupervisorScope } from '../support/supervisor-harness'

aroundEach(withSupervisorScope)

const idle = { id: 'web', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] }

describe('the usage history a supervisor feeds', () => {
  it('records the readings of a running server', async () => {
    const { supervisor, usage } = await makeSupervisor([idle])
    await supervisor.start('web')

    const point = await waitFor(async () => (await usage.history('web', 1)).points[0])
    expect(point.rssMax).toBeGreaterThan(0)
  })

  it('makes a removed entry\'s history unreachable', async () => {
    const { supervisor, store, usage } = await makeSupervisor([idle])
    usage.record('web', { cpuPercent: 1, rssBytes: 1 })
    expect((await usage.history('web', 1)).points).toHaveLength(1)

    store.removeServer('web')
    await waitFor(() => supervisor.views().length === 0)

    expect((await usage.history('web', 1)).points).toEqual([])
  })
})
