import type { LogQuery, LogServerInfo } from '@shared/api-client'
import type { LogHistoryView, LogLine } from '@shared/contracts'
import type { Ref } from 'vue'
import { errorMessage } from '@shared/error-message'
import { onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue'

const SEARCH_DEBOUNCE_MS = 300

export interface LogFilesSource {
  workspaceId: () => string
  /** The server whose log is shown. The page owns it; this keeps it on a server that exists. */
  selected: Ref<string | null>
  /** The page shows the live stream, so the files are not read. */
  live: () => boolean
  tail: () => number
  /** Blank for every stream. */
  stream: () => string
  search: () => string
  /** A server to open first when the list has it, such as one named in the URL. */
  preferred?: () => string | null
  fetchLogServers: (workspaceId: string) => Promise<LogServerInfo[]>
  fetchLogHistory: (serverId: string, query: LogQuery, workspaceId: string) => Promise<LogHistoryView>
}

/** The persisted logs page: a workspace's log servers, and the tail (or search) of the one selected. */
export function useLogFiles(source: LogFilesSource) {
  const { selected } = source
  const servers = ref<LogServerInfo[]>([])
  const listLoading = ref(true)
  const lines = shallowRef<LogLine[]>([])
  /** How many lines the last search read, as the panel reported it. `null` when not searching. */
  const searched = ref<number | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  // Bumped per request, so a slow answer for the last workspace or server cannot replace a newer one.
  let listRequest = 0
  let tailRequest = 0

  async function loadServers(): Promise<void> {
    const token = ++listRequest
    listLoading.value = true
    try {
      const list = await source.fetchLogServers(source.workspaceId())
      if (token !== listRequest)
        return
      servers.value = list
      const listed = (id: string | null | undefined): id is string => list.some(server => server.serverId === id)
      const preferred = source.preferred?.()
      if (listed(preferred))
        selected.value = preferred
      else if (!listed(selected.value))
        selected.value = list[0]?.serverId ?? null
    }
    catch (caught) {
      if (token === listRequest)
        error.value = errorMessage(caught)
    }
    finally {
      if (token === listRequest)
        listLoading.value = false
    }
  }

  async function loadTail(): Promise<void> {
    const id = selected.value
    if (id === null || source.live())
      return
    const token = ++tailRequest
    loading.value = true
    error.value = null
    try {
      const stream = source.stream()
      const search = source.search().trim()
      const history = await source.fetchLogHistory(id, {
        tail: source.tail(),
        // Absent, not empty: the panel reads a missing filter as "no filter".
        ...(stream.length > 0 ? { stream } : {}),
        ...(search.length > 0 ? { search } : {}),
      }, source.workspaceId())
      if (token !== tailRequest)
        return
      lines.value = history.lines
      searched.value = history.searched ?? null
    }
    catch (caught) {
      if (token === tailRequest)
        error.value = errorMessage(caught)
    }
    finally {
      if (token === tailRequest)
        loading.value = false
    }
  }

  /** Drops a tail still on its way. */
  function cancelTail(): void {
    tailRequest += 1
    loading.value = false
  }

  function clearLines(): void {
    lines.value = []
  }

  watch([selected, source.tail, source.stream, source.live], () => {
    if (source.live()) {
      cancelTail()
      // It describes the last search of the file, and the live stream has none.
      searched.value = null
    }
    else {
      void loadTail()
    }
  })

  /** Debounced: each request reads and parses up to 5000 lines in the panel. */
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  watch(source.search, () => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => void loadTail(), SEARCH_DEBOUNCE_MS)
  })
  onScopeDispose(() => clearTimeout(searchTimer))

  // The same ids name other files in another workspace.
  watch(source.workspaceId, () => {
    cancelTail()
    servers.value = []
    selected.value = null
    clearLines()
    void loadServers().then(loadTail)
  })

  onMounted(() => void loadServers().then(loadTail))

  return { servers, listLoading, lines, searched, loading, error, loadServers, loadTail, clearLines }
}
