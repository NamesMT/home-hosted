import { openWorkspaceStore } from '#src/cli/offline-store'
import { addServerEntry } from '#src/helpers/server-create'

/**
 * One entry through `add`'s own path, so an existing id fails that entry (`409 SERVER_EXISTS`) and the
 * import keeps going. The caller validates against the schema first.
 */
export async function addServerEntryOffline(entry: Record<string, unknown>, workspace?: string): Promise<void> {
  const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
  const recorded = readRuntime()
  const live = recorded !== null && await runtimeIsAlive(recorded)
  const where = workspace === undefined || workspace.length === 0 ? '' : `?workspace=${encodeURIComponent(workspace)}`

  if (live) {
    const answer = await requestControl(recorded, `/_hh/servers${where}`, 15_000, 'POST', entry)
    if (answer === null)
      throw new Error(`the control panel is not answering on ${recorded.probeUrl}`)
    if (answer.status === 409)
      throw new Error(`already exists${workspace === undefined ? '' : ` in ${workspace}`}`)
    if (answer.status !== 201) {
      const body = answer.body as { message?: string } | null
      throw new Error(body?.message ?? `the panel answered ${answer.status}`)
    }
    return
  }

  const { id, store } = await openWorkspaceStore(workspace)
  addServerEntry(store, entry)
  await (await import('#src/cli/audit')).auditCli('import', { workspace: id, id: String(entry.id) })
}
