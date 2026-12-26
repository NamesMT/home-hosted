import type { DeployHook } from '@shared/contracts'
import { errorMessage } from '@shared/error-message'
import { ref } from 'vue'

/** Setting up, replacing or ending a server's push webhook; its secret is shown until the page is left. */
export function useDeployHook({ create, end, changed }: { create: () => Promise<DeployHook>, end: () => Promise<unknown>, changed: () => void }) {
  const made = ref<{ url: string, secret: string } | null>(null)
  const busy = ref(false)
  const error = ref<string | null>(null)

  async function run(work: () => Promise<void>): Promise<void> {
    busy.value = true
    error.value = null
    try {
      await work()
      changed()
    }
    catch (caught) {
      error.value = errorMessage(caught)
    }
    finally {
      busy.value = false
    }
  }

  const set = (): Promise<void> => run(async () => {
    const { path, secret } = await create()
    made.value = { url: new URL(path, window.location.origin).href, secret }
  })
  const remove = (): Promise<void> => run(async () => {
    await end()
    made.value = null
  })

  return { made, busy, error, set, remove }
}
