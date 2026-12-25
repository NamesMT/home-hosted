import type { ConfigChange, ConfigUndone } from '@shared/contracts'
import { fetchConfigHistory, undoConfigChange } from '@shared/api-client'
import { errorMessage } from '@shared/error-message'
import { ref, watch } from 'vue'

/**
 * The config changes of one workspace, or of the panel-wide settings (`null`), and undoing one. Read when
 * shown, after the page saved, and on request: a record to consult, not a live feed.
 */
export function useConfigHistory(source: { workspaceId: () => string | null, saving: () => boolean, undone: (result: ConfigUndone) => Promise<void> | void }) {
  const changes = ref<ConfigChange[]>([])
  const loading = ref(true)
  const busy = ref(false)
  const error = ref<string | null>(null)
  const warnings = ref<string[]>([])

  async function refresh(): Promise<void> {
    const workspace = source.workspaceId()
    loading.value = true
    try {
      const answer = await fetchConfigHistory(workspace)
      if (workspace !== source.workspaceId())
        return
      changes.value = answer.changes
      error.value = null
    }
    catch (caught) {
      if (workspace === source.workspaceId())
        error.value = errorMessage(caught)
    }
    finally {
      if (workspace === source.workspaceId())
        loading.value = false
    }
  }

  async function undo(change: ConfigChange): Promise<void> {
    if (busy.value)
      return
    const workspace = source.workspaceId()
    busy.value = true
    error.value = null
    warnings.value = []
    let refusal: string | null = null
    try {
      const result = await undoConfigChange(workspace, change.id)
      if (workspace === source.workspaceId())
        warnings.value = result.warnings
      await source.undone(result)
    }
    catch (caught) {
      refusal = errorMessage(caught)
    }
    finally {
      busy.value = false
    }
    await refresh()
    if (refusal !== null && workspace === source.workspaceId())
      error.value = refusal
  }

  watch(source.workspaceId, () => {
    changes.value = []
    warnings.value = []
    void refresh()
  }, { immediate: true })

  watch(source.saving, (saving) => {
    if (!saving)
      void refresh()
  })

  return { changes, loading, busy, error, warnings, refresh, undo }
}

/** Whether undoing would remove a server or a job, which stops it and deletes its stored secrets. */
export function undoRemovesEntry(change: ConfigChange): boolean {
  return change.changes.some(({ path, before }) => before === undefined && /^(?:servers|jobs)\.[^.]+$/.test(path))
}
