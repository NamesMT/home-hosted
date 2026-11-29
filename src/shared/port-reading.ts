import type { PortState, ServerStatus } from './contracts'

/**
 * What a person reads in a server's port cell.
 *
 * The panel's `portState` only answers "does something accept on the port": an entry with no port
 * reads `unknown` forever, and a running entry's own listener reads `in-use` — the same word a
 * conflict uses. This splits those out so both UIs say the same thing.
 */
export type PortReading = 'none' | 'listening' | 'free' | 'in-use' | 'unknown'

/** Structural, so `noc-console`'s decoded rows fit without a cast. */
export interface PortSource {
  status: ServerStatus
  portState: PortState
  config: { port?: number | null }
}

export function portReading(server: PortSource): PortReading {
  if (server.config.port === undefined || server.config.port === null)
    return 'none'
  // While the entry runs, an occupied port is its own process answering; a foreign holder is a
  // `conflict`, never `running`.
  if (server.portState === 'in-use' && server.status === 'running')
    return 'listening'
  return server.portState
}
