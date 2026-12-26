import type { ConfigDiff } from '#src/config/change-log'
import type { ConfigFileKind } from '#src/shared/contracts'
import { isDeepStrictEqual } from 'node:util'
import { parseTolerant } from '#src/config/parse'
import { BACKUP_MERGE_KEYS, CONTROL_MERGE_KEYS, EMPTY_MERGE_KEYS, NOTIFICATION_MERGE_KEYS, PROXY_MERGE_KEYS, SERVER_MERGE_KEYS } from '#src/config/patch'
import { backupsSchema, controlSchema, ddnsConfigSchema, defaultsSchema, hostSchema, logsSchema, notificationsSchema, proxyConfigSchema } from '#src/config/schema'
import { jobSchema } from '#src/shared/contracts'
import { isRecord } from '#src/shared/shape'

/** One `/api` call that takes the config a step closer to `next`. */
export interface UndoCall {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
}

type Fields = Record<string, unknown>
type Entry = Fields & { id: string }

/** The differences one call takes back together: one entry of a list, or what one settings route owns. */
export function undoSteps(file: ConfigFileKind, diffs: readonly ConfigDiff[]): ConfigDiff[][] {
  const steps = new Map<string, ConfigDiff[]>()
  for (const diff of diffs) {
    const group = diff.path[0]
    const step = file === 'servers' || file === 'jobs' ? diff.path[1] ?? '' : group === 'proxy' || group === 'ddns' ? group : 'rest'
    steps.set(step, [...(steps.get(step) ?? []), diff])
  }
  // The panel's own settings last: they may move the listener.
  return [...steps].sort(([left], [right]) => Number(left === 'rest') - Number(right === 'rest')).map(([, step]) => step)
}

/**
 * The calls that turn `current` into `next`, both as the file holds them. Undoing goes through the same
 * routes as the change did, so their scopes, refusals and side effects (stopping a removed server,
 * reloading the proxy, moving the listener) are the ones that apply.
 */
export function undoCalls(file: ConfigFileKind, current: Fields, next: Fields): UndoCall[] {
  switch (file) {
    case 'servers':
      return entryCalls('/api/servers', entriesOf(current.servers), entriesOf(next.servers), entry => ({ method: 'PUT', path: `/api/servers/${entry.id}`, body: entry }))
    case 'jobs':
      return entryCalls('/api/jobs', entriesOf(current.jobs), entriesOf(next.jobs), entry => ({ method: 'POST', path: '/api/jobs', body: entry }), entry => ({ method: 'PATCH', path: `/api/jobs/${entry.id}`, body: jobPatch(entry) }))
    case 'settings': {
      const patch = {
        ...groupPatch('defaults', current, next, defaultsSchema, SERVER_MERGE_KEYS),
        ...groupPatch('logs', current, next, logsSchema, EMPTY_MERGE_KEYS),
        ...groupPatch('notifications', current, next, notificationsSchema, NOTIFICATION_MERGE_KEYS),
      }
      return [
        ...(Object.keys(patch).length === 0 ? [] : [{ method: 'PATCH' as const, path: '/api/settings/workspace', body: patch }]),
        // Replaced whole by its route.
        ...(isDeepStrictEqual(current.ddns, next.ddns) ? [] : [{ method: 'PUT' as const, path: '/api/ddns', body: resolved('ddns', next.ddns, ddnsConfigSchema) }]),
      ]
    }
    case 'panel': {
      const { proxy } = groupPatch('proxy', current, next, proxyConfigSchema, PROXY_MERGE_KEYS) as { proxy?: Fields }
      const patch = {
        ...groupPatch('host', current, next, hostSchema, EMPTY_MERGE_KEYS),
        ...groupPatch('backups', current, next, backupsSchema, BACKUP_MERGE_KEYS),
        ...groupPatch('control', current, next, controlSchema, CONTROL_MERGE_KEYS),
      }
      // Left out, a route's `access` would stay as it is.
      const table = Array.isArray(proxy?.routes) ? { routes: proxy.routes.map(route => ({ access: null, ...route as Fields })) } : {}
      return [
        ...(proxy === undefined ? [] : [{ method: 'PATCH' as const, path: '/api/proxy', body: { ...proxy, ...table } }]),
        ...(Object.keys(patch).length === 0 ? [] : [{ method: 'PATCH' as const, path: '/api/settings', body: patch }]),
      ]
    }
  }
}

function entriesOf(value: unknown): Entry[] {
  return Array.isArray(value) ? value.filter((entry): entry is Entry => isRecord(entry) && typeof entry.id === 'string') : []
}

function entryCalls(path: string, current: Entry[], next: Entry[], create: (entry: Entry) => UndoCall, change = create): UndoCall[] {
  const removed = current.filter(entry => !next.some(kept => kept.id === entry.id))
  return [
    ...removed.map(entry => ({ method: 'DELETE' as const, path: `${path}/${encodeURIComponent(entry.id)}` })),
    ...next.flatMap((entry) => {
      const before = current.find(known => known.id === entry.id)
      return before === undefined ? [create(entry)] : isDeepStrictEqual(before, entry) ? [] : [change(entry)]
    }),
  ]
}

/** The whole job as a patch: a field the old one did not set goes back to its default, or is cleared. */
function jobPatch(entry: Entry): Fields {
  const { id: _id, ...job } = resolved('job', entry, jobSchema)
  return { label: null, description: null, schedule: null, ...job }
}

function resolved(name: string, group: unknown, schema: unknown): Fields {
  const { value, error } = parseTolerant(group ?? {}, schema as (input: unknown) => unknown, name, [])
  return error === null ? value as Fields : group as Fields
}

function groupPatch(key: string, current: Fields, next: Fields, schema: unknown, mergeKeys: Set<string>): Fields {
  if (isDeepStrictEqual(current[key], next[key]))
    return {}
  const patch = fieldsPatch(resolved(key, current[key], schema), resolved(key, next[key], schema), mergeKeys)
  return Object.keys(patch).length === 0 ? {} : { [key]: patch }
}

/** What differs, with `null` for a key to clear; a group its route merges is itself a patch (`null`: at every depth). */
function fieldsPatch(current: Fields, next: Fields, mergeKeys: Set<string> | null): Fields {
  const patch: Fields = {}
  for (const key of new Set([...Object.keys(current), ...Object.keys(next)])) {
    const before = current[key]
    const after = next[key]
    if (isDeepStrictEqual(before, after))
      continue
    patch[key] = (mergeKeys === null || mergeKeys.has(key)) && isRecord(before) && isRecord(after)
      ? fieldsPatch(before, after, null)
      : after ?? null
  }
  return patch
}
