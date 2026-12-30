import type { ServerConfig, ServerView } from '#src/shared/contracts'

/** Avoid serializing arbitrary strings or merged objects from the saved configuration. */
export function previewValues(before: ServerConfig, after: ServerConfig, changed: string[]) {
  const keys = ['port', 'persistent', 'enabled', 'autostart', 'logBufferLines'] as const
  return keys.filter(key => changed.includes(key)).map(key => ({ key, before: before[key] ?? null, after: after[key] ?? null }))
}

/** A bulk preview reads one inventory. A single preview requests only its target. */
export async function beforeEdit(workspace: string, id?: string) {
  const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
  const runtime = readRuntime()
  if (!runtime || !await runtimeIsAlive(runtime))
    return null
  const path = id === undefined ? '/_hh/servers' : `/_hh/servers/${encodeURIComponent(id)}`
  const answer = await requestControl(runtime, `${path}?workspace=${encodeURIComponent(workspace)}`, 5000, 'GET')
  const body = answer?.body as { workspaceId?: string, servers?: ServerView[] } | null
  if (answer?.status !== 200 || body?.workspaceId !== workspace)
    return null
  const servers = id === undefined ? body.servers : [answer.body as ServerView]
  if (!Array.isArray(servers))
    return null
  return new Map(servers.map(view => [view.id, {
    status: view.status,
    restartRequired: view.restartRequired === true,
    restartFields: view.restartFields ?? (view.restartRequired ? null : []),
  }]))
}
