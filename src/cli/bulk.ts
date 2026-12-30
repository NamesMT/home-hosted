import type { ServerView } from '#src/shared/contracts'
import process from 'node:process'
import { defineCommand } from 'citty'
import { fail, printJson } from '#src/cli/io'
import { confirmStarted } from '#src/cli/server'
import { snoozeMinutes } from '#src/cli/snooze'
import { dependenciesOf, dependentsOf, orderByDependencies } from '#src/services/dependencies'

const idPattern = /^[a-z0-9][a-z0-9_-]*$/

export const bulkCommand = defineCommand({
  meta: { name: 'bulk' },
  args: {
    action: { type: 'positional', required: true },
    ids: { type: 'positional', required: true },
    workspace: { type: 'string', alias: 'w', required: true },
    set: { type: 'string' },
    for: { type: 'string' },
    ifPreview: { type: 'string' },
    apply: { type: 'boolean' },
    json: { type: 'boolean' },
  },
  async run({ args, rawArgs }) {
    const deadline = Date.now() + 120_000
    const { action, workspace } = args
    const set: string[] = []
    let ifPreview: string | undefined
    const seen = new Set<string>()
    for (let i = 2; i < rawArgs.length; i++) {
      const word = rawArgs[i] === '-w' ? '--workspace' : rawArgs[i]!
      if (word === '--set' && action === 'edit') {
        const value = rawArgs[++i]
        if (!value || value.startsWith('-'))
          fail('--set needs a key=value')
        set.push(value)
        continue
      }
      if (word === '--if-preview' && action === 'edit') {
        if (ifPreview !== undefined)
          fail('use --if-preview once')
        const value = rawArgs[++i]
        if (!value || value.startsWith('-'))
          fail('--if-preview needs the previewId from bulk edit')
        ifPreview = value
        continue
      }
      if (seen.has(word) || !['--apply', '--json', '--workspace', '--for'].includes(word))
        fail('use each bulk option once, with a separate value')
      seen.add(word)
      if (word === '--workspace' || word === '--for') {
        const value = rawArgs[++i]
        if (!value || value.startsWith('-'))
          fail(`${word} needs a value`)
      }
    }
    const ids = args.ids.split(',')
    if (rawArgs[0] !== action || rawArgs[1] !== args.ids || args._.length !== 2 || !['start', 'stop', 'restart', 'maintenance', 'edit'].includes(action))
      fail('use bulk start|stop|restart|maintenance|edit <id,id,...> --workspace <id>')
    if (!idPattern.test(workspace) || ids.some(id => !idPattern.test(id)) || new Set(ids).size !== ids.length)
      fail('name one workspace and distinct server ids without spaces')
    const maintenance = action === 'maintenance'
    const minutes = args.for === 'off' ? null : snoozeMinutes(args.for ?? '')
    if (maintenance ? minutes === null && args.for !== 'off' : args.for !== undefined)
      fail('only maintenance takes --for and requires 30m, 2h, 3d (up to a week), or off')
    if (action === 'edit')
      return editMany(ids, workspace, set, seen.has('--apply'), deadline, ifPreview)
    const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
    const runtime = readRuntime()
    if (!runtime || !await runtimeIsAlive(runtime))
      fail('bulk requires a running panel')
    const query = `?workspace=${workspace}`
    const inventory = await requestControl(runtime, `/_hh/servers${query}`, 15000, 'GET')
    const state = inventory?.body as { workspaceId?: string, servers?: ServerView[] } | null
    if (inventory?.status !== 200 || state?.workspaceId !== workspace || !Array.isArray(state.servers))
      fail(`cannot verify workspace "${workspace}" on the running panel`)
    const views = new Map(state.servers.map(view => [view.id, view]))
    const configs = state.servers.map(view => view.config)
    const selected = new Set(ids)
    for (const id of ids) {
      const view = views.get(id)
      if (!view)
        fail(`unknown server "${id}" in "${workspace}"`)
      if (action === 'start' || action === 'restart') {
        if (!view.config.enabled)
          fail(`"${id}" is disabled`)
        for (const dep of dependenciesOf(view.config, configs)) {
          if (!selected.has(dep.id) && views.get(dep.id)?.status !== 'running')
            fail(`"${id}" needs "${dep.id}" running first. Include it or start it separately.`)
        }
      }
    }
    const order = maintenance ? ids : orderByDependencies(configs).filter(entry => selected.has(entry.id)).map(entry => entry.id)
    if (action === 'stop')
      order.reverse()
    const apply = seen.has('--apply')
    const starts = action === 'start' || action === 'restart'
    const nested = !apply && (action === 'stop' || action === 'restart')
      ? await (await import('#src/helpers/discovery')).nestedEntries(runtime.dataRoot)
      : null
    const entries = order.map((id) => {
      const view = views.get(id)!
      const dependents = action === 'stop' || action === 'restart'
        ? dependentsOf(view.config, configs).map(dep => dep.id).filter(dep => !selected.has(dep) && views.get(dep)?.status === 'running')
        : []
      return {
        id,
        previousStatus: view.status,
        nestedPanel: nested?.has(`${workspace}/${id}`) || undefined,
        snoozedUntil: view.snoozedUntil,
        dependents: dependents.length ? dependents : undefined,
        result: apply ? 'skipped' : 'planned',
        error: undefined as string | undefined,
      }
    })
    if (apply) {
      for (const entry of entries) {
        const path = maintenance ? `/_hh/api/servers/${entry.id}/snooze` : `/_hh/servers/${entry.id}/${action}`
        const remaining = deadline - Date.now()
        if (remaining <= 0) {
          entry.error = 'batch deadline reached before this action'
          process.exitCode = 1
          break
        }
        const url = path + query + (starts ? '&requireRunningDependencies=true' : '')
        const answer = await requestControl(runtime, url, remaining, maintenance && minutes === null ? 'DELETE' : 'POST', maintenance && minutes !== null ? { minutes, pauseRecovery: true } : undefined)
        const body = answer?.body as { ok?: boolean, until?: number, code?: string, error?: string, message?: string, dependents?: string[] } | null
        if (answer?.status !== 200 || body?.ok !== true) {
          entry.result = answer === null ? 'unknown' : 'failed'
          entry.error = body?.error ?? body?.message ?? body?.code ?? 'no confirmed response, check status before retrying'
          process.exitCode = 1
          break
        }
        if (starts) {
          try {
            const settled = await confirmStarted(entry.id, workspace, { runtime, deadline })
            if (settled?.status !== 'running') {
              entry.result = 'unknown'
              entry.error = 'could not confirm running state'
              process.exitCode = 1
              break
            }
          }
          catch (error) {
            entry.result = 'failed'
            entry.error = error instanceof Error ? error.message : String(error)
            process.exitCode = 1
            break
          }
        }
        if (body.dependents?.length)
          entry.dependents = body.dependents
        entry.result = 'completed'
        if (maintenance)
          entry.snoozedUntil = body.until
      }
    }
    printJson({ workspace, action, apply, minutes: maintenance ? minutes : undefined, entries })
  },
})

function parseBulkPreviews(raw: string, ids: readonly string[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const part of raw.split(',')) {
    const eq = part.indexOf('=')
    if (eq <= 0)
      fail('--if-preview needs the previewId string returned by bulk edit preview')
    const id = part.slice(0, eq)
    const token = part.slice(eq + 1)
    if (!/^[a-f0-9]{64}$/.test(token) || map.has(id))
      fail('--if-preview contains an invalid or duplicate preview entry')
    map.set(id, token)
  }
  if (map.size !== ids.length || ids.some(id => !map.has(id)))
    fail('--if-preview does not match the named servers — preview again before applying')
  return map
}

async function editMany(ids: string[], workspace: string, set: string[], apply: boolean, deadline: number, ifPreview?: string) {
  if (ifPreview !== undefined && !apply)
    fail('--if-preview requires --apply on bulk edit')
  const previewMap = ifPreview === undefined ? null : parseBulkPreviews(ifPreview, ids)
  const { openOfflineStore } = await import('#src/cli/offline-store')
  const { store } = await openOfflineStore(workspace, { write: false })
  const { buildPatch, validatePatch } = await import('#src/cli/patch-args')
  const { serverPatchSchema } = await import('#src/shared/contracts')
  const { pendingRestartFields, restartRelevant } = await import('#src/services/supervisor/restart-required')
  const { isDeepStrictEqual } = await import('node:util')
  const built = buildPatch({ set, unset: [] })
  if ('error' in built)
    fail(built.error)
  const keys = Object.keys(built.patch)
  const allowed = ['persistent', 'autostart', 'restart', 'health', 'logBufferLines']
  if (!keys.length || keys.some(key => !allowed.includes(key)))
    fail(`bulk edit accepts --set for ${allowed.join(', ')}`)
  const checked = await validatePatch(serverPatchSchema, built)
  if ('error' in checked)
    fail(checked.error)
  const { beforeEdit, previewValues } = await import('#src/cli/edit-preview')
  const live = apply ? null : await beforeEdit(workspace)
  const entries = ids.map((id) => {
    const current = store.getServer(id)
    if (!current)
      fail(`unknown server "${id}" in "${workspace}"`)
    const { server: proposed, previewId } = store.editServer(id, checked.value, { dryRun: true })
    const changedFields = (keys as (keyof typeof current)[]).filter(key => !isDeepStrictEqual(current[key], proposed[key]))
    const nextStartFields = pendingRestartFields(proposed, restartRelevant(current))
    const preview = apply ? undefined : { previewId, liveBefore: live?.get(id) ?? null, values: previewValues(current, proposed, changedFields) }
    return { id, ...preview, changedFields, nextStartFields, result: !changedFields.length && !previewMap ? 'unchanged' : apply ? 'skipped' : 'planned', error: undefined as string | undefined }
  })
  const batchPreviewId = apply ? undefined : entries.map(entry => `${entry.id}=${entry.previewId}`).join(',')
  if (apply) {
    const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
    const runtime = readRuntime()
    if (!runtime || !await runtimeIsAlive(runtime))
      fail('applying bulk changes requires a running panel')
    for (const entry of entries) {
      if (entry.result === 'unchanged')
        continue
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        entry.error = 'batch deadline reached before this action'
        process.exitCode = 1
        break
      }
      const guard = previewMap?.get(entry.id)
      const query = `?workspace=${encodeURIComponent(workspace)}${guard === undefined ? '' : `&ifPreview=${guard}`}`
      const answer = await requestControl(runtime, `/_hh/api/servers/${encodeURIComponent(entry.id)}${query}`, remaining, 'PATCH', checked.value)
      if (answer?.status !== 200) {
        entry.result = answer === null ? 'unknown' : 'failed'
        const body = answer?.body as { message?: string } | null
        entry.error = guard && answer?.status === 400 && body?.message === 'validation failed'
          ? 'The panel rejected this guarded edit. Check the patch and panel version before retrying with --if-preview.'
          : body?.message ?? 'check saved settings before retrying'
        process.exitCode = 1
        break
      }
      entry.result = 'completed'
    }
  }
  printJson({ workspace, action: 'edit', apply, ...(batchPreviewId === undefined ? {} : { previewId: batchPreviewId }), entries })
}
