import type { ServerConfig } from '#src/shared/contracts'
import { isDeepStrictEqual } from 'node:util'
import { defineCommand } from 'citty'
import { fail, printJson } from '#src/cli/io'
import { openOfflineStore } from '#src/cli/offline-store'
import { readRef } from '#src/cli/server-ref'
import { decimalPort } from '#src/cli/values'
import { isRecord } from '#src/shared/shape'

function sources(effective: Record<string, unknown>, saved: Record<string, unknown>, defaults: Record<string, unknown>, prefix = ''): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [key, value] of Object.entries(effective)) {
    const path = prefix + key
    const local = saved[key]
    const inherited = defaults[key]
    if (isRecord(value) && ['health', 'restart', 'stop', 'http', 'resources'].includes(key)) {
      Object.assign(result, sources(value, isRecord(local) ? local : {}, isRecord(inherited) ? inherited : {}, `${path}.`))
      continue
    }
    result[path] = Object.hasOwn(saved, key) ? 'server' : Object.hasOwn(defaults, key) ? 'workspace' : 'built-in'
  }
  return result
}

export async function inspectSaved(id: string, workspace?: string, compare?: string): Promise<void> {
  const { store, id: workspaceId } = await openOfflineStore(workspace, { write: false })
  const server = store.getServer(id)
  if (!server)
    fail(`unknown server "${id}" in ${workspaceId}`)
  if (compare !== undefined) {
    const ref = readRef(compare, workspaceId)
    const other = store.getServer(ref.id)
    if (!other)
      fail(`unknown server "${ref.id}" in ${workspaceId}`)
    const keys = new Set([...Object.keys(server), ...Object.keys(other)] as (keyof ServerConfig)[])
    const changedFields = [...keys].filter(key => key !== 'id' && !isDeepStrictEqual(server[key], other[key]))
    printJson({ workspaceId, id, compare: ref.id, changedFields })
    return
  }
  const raw = store.raw.servers.servers
  const saved = Array.isArray(raw) ? raw.find(entry => isRecord(entry) && entry.id === id) : undefined
  const defaults = store.raw.settings.defaults
  if (!isRecord(saved))
    fail('cannot identify the saved declaration')
  printJson({ workspaceId, id, sources: sources({ ...server }, saved, isRecord(defaults) ? defaults : {}) })
}

export async function checkPath(id: string, workspace: string | undefined, path: string): Promise<void> {
  if (!/^\/(?!\/)/.test(path) || /[\s\\#]/.test(path))
    fail('give a local HTTP path such as /ready')
  const { requirePanelApi } = await import('#src/cli/panel-api')
  const { server } = await requirePanelApi('GET', `/api/servers/${encodeURIComponent(id)}`, { query: { workspace }, why: 'checking a running server' })
  const view = server as { status: string, restartRequired?: boolean, restartFields?: string[], config: ServerConfig, workspaceId: string }
  if (view.status !== 'running' || view.config.port === null)
    fail('a running service with a declared port is required')
  if (view.restartRequired && (!view.restartFields || view.restartFields.some(key => key === 'port' || key === 'bind')))
    fail('cannot verify the active port and bind address until pending changes are resolved')
  const { displayHost } = await import('#src/helpers/bind')
  const { probeHealth } = await import('#src/providers/health-check')
  const { health, port } = view.config
  const result = await probeHealth({ mode: 'http', hosts: [...new Set(['127.0.0.1', displayHost(view.config.bind)])], port, timeoutMs: health.timeoutMs, http: { ...health.http, path } })
  printJson({ id, workspaceId: view.workspaceId, ...result })
}

export const cloneCommand = defineCommand({
  meta: { name: 'clone' },
  args: {
    source: { type: 'positional', required: true },
    id: { type: 'positional', required: true },
    workspace: { type: 'string', alias: 'w' },
    port: { type: 'string', required: true },
    apply: { type: 'boolean' },
    json: { type: 'boolean' },
  },
  async run({ args }) {
    const ref = readRef(args.source, args.workspace)
    const { store, id: workspaceId } = await openOfflineStore(ref.workspace, { write: false })
    const source = store.getServer(ref.id)
    if (!source)
      fail('unknown source server')
    const id = readRef(args.id, workspaceId).id
    if (store.getServer(id))
      fail('the destination id already exists')
    const port = args.port === 'none' ? null : decimalPort(args.port)
    if (port === null && args.port !== 'none')
      fail('choose a port or none')
    if (port !== null && store.servers.some(entry => entry.port === port))
      fail('that port is already declared in this workspace')
    const { command, args: argv, cwd, restart, health, resources, secretEnv } = source
    const entry = {
      id,
      command,
      args: argv,
      cwd,
      restart,
      health,
      resources,
      secretEnv,
      port,
      enabled: false,
      autostart: false,
      persistent: false,
      bind: 'local',
      onPortConflict: 'block',
    }
    const { serverCreateSchema } = await import('#src/shared/contracts')
    if (!serverCreateSchema.allows(entry))
      fail('the source cannot be represented as a new declaration')
    if (args.apply === true) {
      const { createEntry } = await import('#src/cli/add')
      await createEntry(entry, workspaceId)
    }
    printJson({ workspaceId, source: ref.id, id, port, applied: args.apply === true, enabled: false, secretNames: secretEnv, omitted: Object.keys(source).filter(key => !Object.hasOwn(entry, key)), copied: ['command', 'args', 'cwd', 'restart', 'health', 'resources', 'secretEnv'], review: 'Review command arguments, working directory and hard-coded ports before enabling. No secret values were retrieved.' })
  },
})

const serverActions = new Set(['cli add', 'cli edit', 'cli rm', 'cli deploy', 'cli import', 'cli secret (server)'])

function serverAction(action: string): boolean {
  return serverActions.has(action) || /^[A-Z]+ \/(?:api|_hh)\/servers(?:\/(?:secrets\/)?:id(?:\/.*)?)?$/.test(action)
}

export const activityCommand = defineCommand({
  meta: { name: 'activity' },
  args: { server: { type: 'string' }, limit: { type: 'string' }, json: { type: 'boolean' } },
  async run({ args }) {
    const target = args.server === undefined ? undefined : readRef(args.server)
    if (target && !target.workspace)
      fail('use --server <workspace>/<id> to select one server')
    const limit = Number(args.limit ?? 30)
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
      fail('use a limit from 1 to 1000')
    const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
    const { readPanelState } = await import('#src/cli/panel-state')
    const runtime = readRuntime()
    if (!runtime || !await runtimeIsAlive(runtime))
      fail('activity requires a running panel')
    const [answer, workspaces] = await Promise.all([
      requestControl(runtime, `/_hh/api/audit?limit=${target ? 1000 : limit}`, 5000, 'GET'),
      readPanelState(runtime),
    ])
    const audit = (answer?.body as { entries?: import('#src/services/audit-log').AuditRecord[] } | null)?.entries
    if (answer?.status !== 200 || !Array.isArray(audit) || !workspaces)
      fail('the panel did not return both audit and runtime history')
    const changes = audit.filter(entry => !target || (
      entry.workspace === target.workspace && entry.id === target.id
      && serverAction(entry.action)
    )).map(({ at, action, actor, via, client, account, workspace, id, fields, outcome }) => ({
      ts: Date.parse(at),
      action,
      actor,
      via,
      client,
      account,
      workspaceId: workspace,
      id,
      fields,
      outcome,
    }))
    const events = workspaces.flatMap(workspace => workspace.servers.filter(server =>
      !target || (workspace.id === target.workspace && server.id === target.id)).flatMap(server =>
      (server.history?.events ?? []).map(({ ts, type, outcome, actor, via, account, client }) => ({
        ts,
        event: type,
        workspaceId: workspace.id,
        id: server.id,
        outcome,
        actor,
        via,
        account,
        client,
      }))))
    printJson({ ...(target ? { workspaceId: target.workspace, id: target.id, auditRecordsScanned: audit.length } : {}), entries: [...changes, ...events].sort((a, b) => b.ts - a.ts).slice(0, limit) })
  },
})
