import type { ServerUsage } from '@shared/contracts'
import { errorMessage } from '@shared/error-message'
import { spanAt, xPercent } from '@shared/usage-chart'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'

const POLL_MS = 60_000

export interface UsageHistorySource {
  workspaceId: () => string
  serverId: () => string
  hours: () => number
  /** Changes when a run starts or ends, which is when the history is stale. */
  revision: () => unknown
  fetchServerUsage: (serverId: string, hours: number, workspaceId: string) => Promise<ServerUsage | null>
}

/** One server's recorded usage, re-read each minute, and the instant a person is reading on it. */
export function useUsageHistory(source: UsageHistorySource) {
  const usage = shallowRef<ServerUsage | null>(null)
  /** The panel has no such route. */
  const unsupported = ref(false)
  const error = ref<string | null>(null)
  const loading = ref(true)
  /** The instant under the pointer or the arrow keys; `null` reads nothing. */
  const cursor = ref<number | null>(null)

  // Bumped per request, so a slow answer for the last server or range cannot replace a newer one.
  let request = 0

  async function load(): Promise<void> {
    const token = ++request
    try {
      const answer = await source.fetchServerUsage(source.serverId(), source.hours(), source.workspaceId())
      if (token !== request)
        return
      usage.value = answer
      unsupported.value = answer === null
      error.value = null
    }
    catch (caught) {
      if (token === request)
        error.value = errorMessage(caught)
    }
    finally {
      if (token === request)
        loading.value = false
    }
  }

  // Separate sources: one getter returning an array counts as changed on every state frame.
  watch([source.workspaceId, source.serverId, source.hours], () => {
    // Nothing of the last server or range may stand under this one's name, not even while loading.
    usage.value = null
    unsupported.value = false
    error.value = null
    loading.value = true
    cursor.value = null
    void load()
  }, { immediate: true })
  watch(source.revision, () => void load())

  const poll = setInterval(() => void load(), POLL_MS)
  onScopeDispose(() => clearInterval(poll))

  /** The span under the cursor, and where its line goes. */
  const reading = computed(() => {
    if (usage.value === null || cursor.value === null)
      return null
    const span = spanAt(usage.value, cursor.value)
    return { ...span, x: xPercent(span.at + usage.value.bucketMs / 2, usage.value) }
  })

  /** `share` is the pointer's position across the plot, 0 to 1. */
  function point(share: number): void {
    const view = usage.value
    if (view !== null)
      cursor.value = view.from + Math.min(1, Math.max(0, share)) * (view.to - view.from)
  }

  /** One span earlier or later; the first press reads the newest. */
  function step(spans: number): void {
    const view = usage.value
    if (view === null)
      return
    const next = cursor.value === null ? view.to : cursor.value + spans * view.bucketMs
    cursor.value = Math.min(view.to, Math.max(view.from, next))
  }

  function leave(): void {
    cursor.value = null
  }

  return { usage, unsupported, error, loading, reading, point, step, leave }
}
