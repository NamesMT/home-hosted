import type { AppState, LogLine, SessionView } from '@shared/contracts'
import type { ConnectionState } from '@shared/live-store'
import type { Ref } from 'vue'
import { AuthRequiredError } from '@shared/api-client'
import { createLiveStore } from '@shared/live-store'
import { streamRecovery } from '@shared/stream-access'
import { reactive, ref } from 'vue'

/** Lines kept per server in the browser; the disk tail holds the archive. */
const MAX_CLIENT_LINES = 8000

export interface PanelStreamSource<State extends AppState> {
  fetchSession: () => Promise<SessionView>
  fetchState: () => Promise<State>
  serverStreamUrl: (serverId: string, workspaceId: string) => string
  /** Points kept per server for its sparklines. */
  seriesCapacity: number
  /** The session lapsed: show the login view. */
  onSignedOut: () => void | Promise<void>
  /** A 401 that signing in cannot fix. The stream stops. */
  onRefused: (message: string) => void
  /** A server's line buffer changed. */
  onLogs: (key: string, lines: LogLine[]) => void
}

/** The state frame, its live stream and the one-second clock, wired once per UI. */
export function createPanelStream<State extends AppState>(source: PanelStreamSource<State>) {
  // Cast: `ref<State>` of a type parameter does not resolve to `Ref<State>`.
  const appState = ref(null) as Ref<State | null>
  const connection = ref<ConnectionState>('connecting')
  const now = ref(Date.now())

  const store = createLiveStore({
    openEventSource: url => new EventSource(url),
    eventsUrl: '/api/events?logs=0',
    serverStreamUrl: (workspaceId, serverId) => source.serverStreamUrl(serverId, workspaceId),
    state: {
      get: () => appState.value,
      set: (state) => {
        appState.value = state as State
      },
    },
    maxLines: MAX_CLIENT_LINES,
    seriesCapacity: source.seriesCapacity,
    checkSession: async () => {
      const recovery = await streamRecovery(source.fetchSession, source.fetchState)
      if (recovery.action === 'login')
        await source.onSignedOut()
      else if (recovery.action === 'refused')
        source.onRefused(recovery.message)
      return recovery.action === 'retry'
    },
    onConnection: (state) => {
      connection.value = state
    },
    onLogs: key => source.onLogs(key, store.lines(key)),
    observe: value => reactive(value) as typeof value,
  })

  let clock: ReturnType<typeof setInterval> | null = null

  function connect(): void {
    clock ??= setInterval(() => {
      now.value = Date.now()
    }, 1000)
    store.connect()
  }

  function disconnect(): void {
    store.disconnect()
    if (clock !== null)
      clearInterval(clock)
    clock = null
  }

  async function readState(): Promise<void> {
    store.applyState(await source.fetchState())
  }

  let firstRead: Promise<void> | null = null

  /**
   * Reads the first frame for a router guard, which needs the workspace list before the shell mounts.
   * Concurrent callers share one read. It never throws, because a guard that does leaves a blank page:
   * the route renders and the stream fills the frame in.
   */
  async function ensureState(): Promise<void> {
    if (appState.value !== null)
      return
    firstRead ??= readState().finally(() => {
      firstRead = null
    })
    try {
      await firstRead
    }
    catch (error) {
      if (error instanceof AuthRequiredError)
        await source.onSignedOut()
    }
  }

  return { appState, connection, now, store, connect, disconnect, readState, ensureState }
}
