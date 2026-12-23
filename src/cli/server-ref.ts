/**
 * How a command names one server or job. An id is unique only inside its workspace, so commands that
 * only read take `<workspace>/<id>` as well as `-w`. A command that changes something refuses it: a
 * guard in front of this CLI may match the id as a whole word, and must not be stepped around.
 */
import { fail, invocation } from '#src/cli/io'

const ID = /^[a-z0-9][a-z0-9_-]*$/

export interface ServerRef {
  id: string
  workspace?: string
}

/** `null` when there is no `/`; otherwise both halves, or a refusal. */
function split(raw: string): Required<ServerRef> | null {
  if (!raw.includes('/'))
    return null
  const [workspace = '', id = '', ...rest] = raw.split('/')
  if (rest.length > 0 || !ID.test(workspace) || !ID.test(id))
    fail(`"${raw}" is neither an id nor <workspace>/<id>`)
  return { workspace, id }
}

/** For a command that only reads: `<id>` or `<workspace>/<id>`, refused when `--workspace` says otherwise. */
export function readRef(raw: string, workspace?: string): ServerRef {
  const named = split(raw)
  if (named === null)
    return { id: raw, workspace }
  if (workspace !== undefined && workspace.length > 0 && workspace !== named.workspace)
    fail(`"${raw}" is in workspace "${named.workspace}", but --workspace says "${workspace}"`)
  return named
}

/** For a command that changes something: a plain id. `rest` is what the pasted form needs after the id. */
export function plainId(raw: string, command: string, rest = ''): string {
  const named = split(raw)
  if (named !== null)
    fail(`${command} takes a plain id; name the workspace with -w: \`${invocation()} ${command} ${named.id}${rest} -w ${named.workspace}\``)
  return raw
}

/** What an unknown id was asked for, so the answer can name the command that would have worked. */
export interface Subject {
  kind: 'server' | 'job'
  id: string
  /** `show`, `job runs`, … as typed after the program name. */
  command: string
}

/** ` — workspace "media" declares one: …`, or nothing. Best effort: it only extends a refusal. */
export async function declaredElsewhere({ kind, id, command }: Subject): Promise<string> {
  const found = await workspacesDeclaring(kind, id).catch(() => [])
  if (found.length === 0)
    return ''
  const names = found.map(workspace => `"${workspace}"`).join(' and ')
  return ` — ${found.length === 1 ? `workspace ${names} declares one` : `workspaces ${names} each declare one`}: \`${invocation()} ${command} ${id} -w ${found[0]}\``
}

/** A panel's refusal of an unknown id. It names the other workspace too, but not the command: say it once. */
export async function unknownRefusal(message: string, subject: Subject): Promise<string> {
  const elsewhere = await declaredElsewhere(subject)
  return elsewhere === '' ? message : `${message.split(' — ')[0]}${elsewhere}`
}

async function workspacesDeclaring(kind: Subject['kind'], id: string): Promise<string[]> {
  const { readRuntime, runtimeIsAlive } = await import('#src/helpers/daemon')
  const runtime = readRuntime()
  if (runtime !== null && await runtimeIsAlive(runtime)) {
    const { readPanelState } = await import('#src/cli/panel-state')
    const state = await readPanelState(runtime, 2500) ?? []
    return state.filter(workspace => (kind === 'server' ? workspace.servers : workspace.jobs ?? []).some(entry => entry.id === id)).map(workspace => workspace.id)
  }
  // Every job command needs a panel.
  if (kind === 'job')
    return []
  const { readWorkspaceIds } = await import('#src/config/workspace-ids')
  const { workspacesPath } = await import('#src/helpers/paths')
  const { serversReader } = await import('#src/cli/down')
  const read = await serversReader()
  return (readWorkspaceIds(workspacesPath) ?? []).filter(workspace => read(workspace).servers.some(server => server.id === id))
}
