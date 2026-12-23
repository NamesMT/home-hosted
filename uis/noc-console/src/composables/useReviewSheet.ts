import type { useUnsavedGuard } from '@ui-shared/useUnsavedGuard'
import { watch } from 'vue'
import { changesOpen } from '@/composables/useUi'

/** A settings page's change-review sheet, which also asks before a navigation drops the edits. */
export function useReviewSheet(guard: ReturnType<typeof useUnsavedGuard>, save: () => Promise<void>) {
  watch(guard.leaving, (asking) => {
    if (asking)
      changesOpen.value = true
  })

  // Closed any way but "discard and leave" (Esc, a click outside, close): the person stays.
  watch(changesOpen, (open) => {
    if (!open && guard.leaving.value)
      guard.stay()
  })

  function openChanges(): void {
    changesOpen.value = true
  }

  function closeChanges(): void {
    changesOpen.value = false
  }

  function saveFromDialog(): void {
    closeChanges()
    void save()
  }

  return { openChanges, closeChanges, saveFromDialog }
}
