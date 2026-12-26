import type { ServerView } from '@shared/contracts'
import type { WorkspaceNews } from '@ui-shared/useWorkspaceSelection'
import type { WorkspaceState } from '@/lib/api'
import { createStoredId } from '@ui-shared/createStoredId'
import { useWorkspaceSelection } from '@ui-shared/useWorkspaceSelection'
import { computed, readonly, watch } from 'vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { useToasts } from '@/composables/useToasts'
import { t } from '@/i18n'
import * as api from '@/lib/api'

const { id: selectedId, remember } = createStoredId('hh.workspace')

const FAILED = {
  create: 'toast.workspaceCreateFailed',
  rename: 'toast.workspaceRenameFailed',
  delete: 'toast.workspaceDeleteFailed',
} as const

/**
 * The workspace a person is looking at. One selection is shared by the whole
 * shell so the header picker, the pages and the command palette agree, and it is
 * persisted per browser so a reload lands where it left off.
 */
export function useWorkspaces() {
  const control = useControlPlane()
  const toasts = useToasts()

  function report(news: WorkspaceNews): void {
    if (news.kind === 'created')
      toasts.success(t('toast.workspaceCreated', { workspace: news.label }))
    else if (news.kind === 'renamed')
      toasts.success(t('toast.workspaceRenamed'))
    else if (news.kind === 'deleted')
      toasts.success(t('toast.workspaceDeleted'))
    else
      toasts.failure(t(FAILED[news.action]), news.message)
  }

  const selection = useWorkspaceSelection<WorkspaceState>({
    workspaces: control.workspaces,
    storedId: selectedId,
    select: remember,
    refresh: () => control.refresh(t('toast.readWorkspacesFailed')),
    createWorkspace: api.createWorkspace,
    renameWorkspace: api.renameWorkspace,
    deleteWorkspace: api.deleteWorkspace,
    report,
  })
  const { workspaces, selected, activeId } = selection

  // The stored workspace may have been deleted from another tab: follow the one shown instead.
  watch([workspaces, selectedId], () => {
    if (selected.value !== null && selected.value.id !== selectedId.value)
      remember(selected.value.id)
  }, { immediate: true })

  const servers = computed<ServerView[]>(() => selected.value?.servers ?? [])

  return {
    ...selection,
    selectedId: readonly(selectedId),
    servers,
    serverById: (id: string): ServerView | undefined => servers.value.find(server => server.id === id),
    seriesOf: (id: string) => control.seriesOf(activeId.value, id),

    refresh: control.refresh,
    start: (id: string) => control.start(activeId.value, id),
    stop: (id: string) => control.stop(activeId.value, id),
    restart: (id: string) => control.restart(activeId.value, id),
    snooze: (id: string, minutes: number | null) => control.snooze(activeId.value, id, minutes),
    startAll: () => control.startAll(activeId.value),
    stopAll: (options: { withPersistent?: boolean } = {}) => control.stopAll(activeId.value, options),
    setEnabled: (id: string, enabled: boolean) => control.setEnabled(activeId.value, id, enabled),
    setAutostart: (id: string, autostart: boolean) => control.setAutostart(activeId.value, id, autostart),
    setBind: (id: string, bind: string) => control.setBind(activeId.value, id, bind),
    freePort: (id: string) => control.freePort(activeId.value, id),
    clearLogs: (id: string) => control.clearLogs(activeId.value, id),
    saveConfig: (id: string, patch: Record<string, unknown>) => control.saveConfig(activeId.value, id, patch),
    createServer: (payload: api.CreateServerPayload) => control.create(activeId.value, payload),
    removeServer: (id: string) => control.remove(activeId.value, id),
  }
}
