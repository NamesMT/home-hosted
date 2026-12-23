import type { LogsConfig, NotificationView, ServerDefaults, WorkspaceView } from '@shared/contracts'
import type { Ref } from 'vue'
import { errorMessage } from '@shared/error-message'
import { computed, readonly, ref } from 'vue'

export type WorkspaceNews
  = | { kind: 'created', label: string }
    | { kind: 'renamed' }
    | { kind: 'deleted' }
    | { kind: 'failed', action: 'create' | 'rename' | 'delete', message: string }

export interface WorkspaceSource<Workspace> {
  workspaces: Readonly<Ref<Workspace[]>>
  /** The id a person last chose. Only a preference: that workspace may have been deleted elsewhere. */
  storedId: Readonly<Ref<string | null>>
  select: (id: string) => void
  /** Re-reads the state frame, so the rest of the shell follows a change. */
  refresh: () => Promise<unknown>
  createWorkspace: (input: { label?: string }) => Promise<Workspace>
  renameWorkspace: (id: string, label: string) => Promise<unknown>
  deleteWorkspace: (id: string) => Promise<unknown>
  /** Tells the person what happened, in the UI's own words. */
  report: (news: WorkspaceNews) => void
}

const creating = ref(false)

/** The workspace a person is looking at, what the frame says about it, and create/rename/delete. */
export function useWorkspaceSelection<Workspace extends Omit<WorkspaceView, 'servers'>>(source: WorkspaceSource<Workspace>) {
  /** The stored one while it exists, otherwise the panel's default (the first). */
  const selected = computed<Workspace | null>(() =>
    source.workspaces.value.find(workspace => workspace.id === source.storedId.value) ?? source.workspaces.value[0] ?? null)

  async function change(action: 'rename' | 'delete', run: () => Promise<unknown>): Promise<boolean> {
    try {
      await run()
      await source.refresh()
      source.report({ kind: action === 'rename' ? 'renamed' : 'deleted' })
      return true
    }
    catch (caught) {
      source.report({ kind: 'failed', action, message: errorMessage(caught) })
      return false
    }
  }

  async function create(label: string): Promise<Workspace | undefined> {
    creating.value = true
    try {
      const workspace = await source.createWorkspace(label.trim().length > 0 ? { label: label.trim() } : {})
      await source.refresh()
      source.select(workspace.id)
      source.report({ kind: 'created', label: workspace.label })
      return workspace
    }
    catch (caught) {
      source.report({ kind: 'failed', action: 'create', message: errorMessage(caught) })
      return undefined
    }
    finally {
      creating.value = false
    }
  }

  return {
    workspaces: source.workspaces,
    selected,
    activeId: computed(() => selected.value?.id ?? ''),
    select: source.select,
    creating: readonly(creating),
    create,
    rename: (id: string, label: string) => change('rename', () => source.renameWorkspace(id, label.trim())),
    remove: (id: string) => change('delete', () => source.deleteWorkspace(id)),

    defaults: computed<ServerDefaults | null>(() => selected.value?.defaults ?? null),
    logsConfig: computed<LogsConfig | null>(() => selected.value?.logs ?? null),
    notifications: computed<NotificationView | null>(() => selected.value?.notifications ?? null),
    configError: computed(() => selected.value?.configError ?? null),
    configWarnings: computed(() => selected.value?.configWarnings ?? []),
    logsDir: computed(() => selected.value?.logsDir ?? null),
    serverCount: computed(() => selected.value?.serverCount ?? 0),
    runningCount: computed(() => selected.value?.runningCount ?? 0),
    crashedCount: computed(() => selected.value?.crashedCount ?? 0),
  }
}
