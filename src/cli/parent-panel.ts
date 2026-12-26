/** The panel that starts this one as a server of its own, which is then what brings it back after a reboot. */
import fs from 'node:fs'
import path from 'node:path'
import { WorkspaceStore } from '#src/config/store'
import { WorkspaceRegistry } from '#src/config/workspaces'
import { dataRoot, parentPanelPath } from '#src/helpers/paths'

export interface ParentPanel {
  home: string
  server: string
  autostart: boolean
}

/**
 * The record only says where to look: anything started from a terminal inside a server inherits it. The
 * proof is an enabled entry on this panel's port.
 */
export function readParentPanel(port: number, file: string = parentPanelPath): ParentPanel | null {
  let home: unknown
  try {
    home = (JSON.parse(fs.readFileSync(file, 'utf8')) as { home?: unknown } | null)?.home
  }
  catch {
    return null
  }
  if (typeof home !== 'string' || !path.isAbsolute(home) || home === dataRoot)
    return null
  const hh = path.join(home, '.hh')
  const registry = new WorkspaceRegistry(path.join(hh, 'workspaces.json'))
  registry.load({ write: false })
  const found = registry.all().flatMap(({ id }) => {
    const store = new WorkspaceStore(id, path.join(hh, id, 'settings.json'), path.join(hh, id, 'servers.config.json'))
    store.load({ write: false })
    return store.servers.filter(server => server.enabled && server.port === port)
  })
  const server = found.find(entry => entry.autostart) ?? found[0]
  return server === undefined ? null : { home, server: server.id, autostart: server.autostart }
}
