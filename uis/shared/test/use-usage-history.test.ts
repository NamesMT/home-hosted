import type { ServerUsage } from '@shared/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import { useUsageHistory } from '../useUsageHistory'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const BUCKET = 300_000
const usage = (tag: number): ServerUsage => ({ bucketMs: BUCKET, from: 0, to: 4 * BUCKET, points: [{ at: BUCKET, cpuAvg: tag }], events: [] })

/** Each read waits until the test answers it, in any order. */
function setup() {
  const server = ref('web')
  const revision = ref(0)
  const asked: Array<{ id: string, answer: (value: ServerUsage | null) => void }> = []
  const scope = effectScope()
  const history = scope.run(() => useUsageHistory({
    workspaceId: () => 'default',
    serverId: () => server.value,
    hours: () => 24,
    revision: () => revision.value,
    fetchServerUsage: id => new Promise(resolve => asked.push({ id, answer: resolve })),
  }))!
  return { server, revision, asked, scope, history }
}

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
}

describe('useUsageHistory', () => {
  it('never shows one server\'s history under another\'s name', async () => {
    const { server, asked, history, scope } = setup()
    server.value = 'api'
    await nextTick()
    expect(history.usage.value).toBeNull()

    asked[1]!.answer(usage(2))
    await settle()
    // The answer for the server already left arrives last.
    asked[0]!.answer(usage(1))
    await settle()

    expect(history.usage.value!.points[0]!.cpuAvg).toBe(2)
    scope.stop()
  })

  it('re-reads when a run starts or ends and once a minute, and stops with its page', async () => {
    const { revision, asked, scope } = setup()
    revision.value += 1
    await nextTick()
    expect(asked).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(asked).toHaveLength(3)

    scope.stop()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(asked).toHaveLength(3)
  })

  it('reads the span under the cursor, a span at a time from the keys', async () => {
    const { asked, history, scope } = setup()
    asked[0]!.answer(usage(7))
    await settle()
    expect(history.reading.value).toBeNull()

    history.point(0.3)
    expect(history.reading.value).toMatchObject({ at: BUCKET, point: { cpuAvg: 7 } })
    history.step(1)
    expect(history.reading.value).toMatchObject({ at: 2 * BUCKET, point: null })
    history.leave()
    history.step(-1)
    expect(history.reading.value!.at, 'the first key press reads the newest span').toBe(4 * BUCKET)
    scope.stop()
  })

  it('says a panel without the route is unsupported, not empty', async () => {
    const { asked, history, scope } = setup()
    asked[0]!.answer(null)
    await settle()
    expect([history.unsupported.value, history.loading.value]).toEqual([true, false])
    scope.stop()
  })
})
