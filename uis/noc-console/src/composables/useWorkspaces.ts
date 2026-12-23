import type { Bind, ServerView, WorkspaceSettingsPatch, WorkspaceView } from '@shared/contracts'
import type { WorkspaceNews } from '@ui-shared/useWorkspaceSelection'
import { useWorkspaceSelection } from '@ui-shared/useWorkspaceSelection'
import { computed, watch } from 'vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { flash } from '@/composables/useUi'
import * as api from '@/lib/api'
import { rememberWorkspace, selectedWorkspaceId } from '@/lib/selection'
import { toServerView } from '@/lib/servers'

function report(news: WorkspaceNews): void {
  if (news.kind === 'created')
    flash(`workspace “${news.label}” created`)
  else if (news.kind === 'failed')
    flash(news.message, 'error')
  else
    flash(`workspace ${news.kind}`)
}

/**
 * The workspace a person is looking at. One selection is shared by the whole
 * shell so the header picker, the pages and the API defaults agree, and it is
 * persisted per browser so a reload lands where it left off.
 */
export function useWorkspaces() {
  const control = useControlPlane()
  const selection = useWorkspaceSelection<WorkspaceView>({
    workspaces: control.workspaces,
    storedId: selectedWorkspaceId,
    select: rememberWorkspace,
    refresh: control.refresh,
    createWorkspace: api.createWorkspace,
    renameWorkspace: api.renameWorkspace,
    deleteWorkspace: api.deleteWorkspace,
    report,
  })
  const { selected, activeId } = selection

  // Resolution lands on a different id than the stored one only when that id no
  // longer exists; keep the persisted preference and the API default in step.
  watch(activeId, (id) => {
    if (id.length > 0 && id !== selectedWorkspaceId.value)
      rememberWorkspace(id)
  }, { immediate: true })

  const servers = computed<ServerView[]>(() =>
    (selected.value?.servers ?? []).map(server => toServerView(server, activeId.value)),
  )

  return {
    ...selection,
    servers,
    serverById: (id: string | null): ServerView | null => (id === null ? null : servers.value.find(server => server.id === id) ?? null),
    seriesOf: (id: string) => control.seriesOf(activeId.value, id),
    ddns: computed(() => selected.value?.ddns ?? null),
    configPath: computed(() => selected.value?.configPath ?? null),
    settingsPath: computed(() => selected.value?.settingsPath ?? null),
    refresh: control.refresh,
    start: (id: string) => control.start(activeId.value, id),
    stop: (id: string) => control.stop(activeId.value, id),
    restart: (id: string) => control.restart(activeId.value, id),
    startAll: () => control.startAll(activeId.value),
    stopAll: (options: { withPersistent?: boolean } = {}) => control.stopAll(activeId.value, options),
    setEnabled: (id: string, enabled: boolean) => control.setEnabled(activeId.value, id, enabled),
    setAutostart: (id: string, autostart: boolean) => control.setAutostart(activeId.value, id, autostart),
    setBind: (id: string, bind: Bind) => control.setBind(activeId.value, id, bind),
    clearLogs: (id: string) => control.clearLogs(activeId.value, id),
    saveConfig: (id: string, patch: api.ServerPatchPayload) => control.saveConfig(activeId.value, id, patch),
    saveSettings: (patch: WorkspaceSettingsPatch) => control.saveWorkspaceSettings(activeId.value, patch),
    createServer: (payload: api.CreateServerPayload) => control.create(activeId.value, payload),
    removeServer: (id: string) => control.remove(activeId.value, id),
    act: (id: string, action: 'start' | 'stop' | 'restart') => control.act(activeId.value, id, action),
    isBusy: (id: string) => control.isBusy(activeId.value, id),
  }
}
