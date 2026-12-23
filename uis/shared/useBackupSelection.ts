import type { BackupSelection } from '@shared/contracts'
import { errorMessage } from '@shared/error-message'
import { onScopeDispose, ref } from 'vue'

/**
 * The backup selection model: every entry a capture could include, and every archive on disk.
 * Not part of the state frame, because building it reads every workspace's `.secrets.json` and
 * stats every archive. Fetched when needed and refetched after anything that changes it.
 * `entries === null` means "not asked yet"; the tree renders a loading state then, because an empty
 * one would read as "there is nothing to back up".
 */
export function useBackupSelection(fetchBackups: () => Promise<BackupSelection>) {
  const selection = ref<BackupSelection | null>(null)
  const error = ref<string | null>(null)
  const loading = ref(false)
  let inFlight: Promise<void> | null = null

  /** Fetch, or join the fetch already running. */
  function load(): Promise<void> {
    inFlight ??= (async () => {
      loading.value = true
      try {
        selection.value = await fetchBackups()
        error.value = null
      }
      catch (caught) {
        error.value = errorMessage(caught)
      }
      finally {
        loading.value = false
        inFlight = null
      }
    })()
    return inFlight
  }

  /** Drop what we have so the next `load()` refetches; used after a create or a delete. */
  function invalidate(): void {
    selection.value = null
  }

  onScopeDispose(() => {
    inFlight = null
  })

  return { selection, error, loading, load, invalidate }
}
