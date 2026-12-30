import type { requestControl, Runtime } from '#src/helpers/daemon'
import type { ServerRef } from '#src/services/backups/restore-plan'
import type { BackupCopy } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { defineCommand } from 'citty'
import { copyLine, finishCopies, runBackupCopy, runBackupPassword } from '#src/cli/backup-offsite'
import { runBackupTest } from '#src/cli/backup-test'
import { agreed, bold, confirmed, dim, exitOnSignals, fail, green, invocation, paint, printJson, promptHidden } from '#src/cli/io'
import { answered, outdatedPanel, panelApi } from '#src/cli/panel-api'
import { plainId } from '#src/cli/server-ref'
import { commaList } from '#src/cli/values'
import { resolveUserPath } from '#src/helpers/paths'
import { appVersion } from '#src/helpers/version'
import { unknownBackupIds } from '#src/shared/backup-scope'
import { errorMessage } from '#src/shared/error-message'
import { formatDateTimeIso } from '#src/shared/ui-format'

/**
 * `backup` — take an archive, list them, or restore one, without a browser.
 *
 * `create` and `restore` plan first; nothing is written without `--confirm` or a yes at a prompt.
 */

interface BackupFileView {
  name: string
  sizeBytes: number
  createdAt: number | null
  /** Only the panel's view carries it; the service's own list does not. */
  automatic?: boolean
  encrypted?: boolean
  /** The off-site copy; absent when none was tried, and from an older panel. */
  copy?: BackupCopy
}

interface CreatedBody {
  file?: { name: string, sizeBytes: number, copy?: BackupCopy }
  warnings?: string[]
}

interface PlanHook {
  serverId: string
  workspaceId: string
  action: 'dump' | 'load'
  ok: boolean
  output?: string
}

interface PlanItem {
  id: string
  kind?: string
  label?: string
  note?: string | null
  /** The plan lists everything; this says whether the request selected it. */
  selected?: boolean
  items?: Array<{ id: string, label?: string, note?: string | null, included?: boolean }>
}

interface PlanRow {
  id: string
  label?: string
  note?: string | null
}

/** Loaded only with no panel to ask: it brings the whole backup engine, zip library included. */
async function offlineBackup(): Promise<import('#src/cli/backup-offline').OfflineBackup> {
  const { createOfflineBackup } = await import('#src/cli/backup-offline')
  return createOfflineBackup()
}

/** Pre-0.14 single-credential slots: listed by the service while empty, noise to anyone on accounts. */
const LEGACY_UNSET = /^global:secrets:(?:password|apiToken)$/

/** `error` means the service refused to write anything; the plan is then empty. */
interface RestoreOutcome {
  items?: PlanItem[]
  skipped?: string[]
  error?: string
  needsPassword?: boolean
  hooks?: PlanHook[]
  restartRequired?: boolean
  createdWorkspaces?: string[]
  replacedUnderRunning?: Array<{ workspaceId: string, serverId: string, path: string }>
}

/** Render plan ids (colon-separated paths) as a tree, one row per prefix. */
function printPlanTree(rows: PlanRow[], out: (text: string) => void = text => process.stdout.write(text)): void {
  const known = new Set(rows.map(row => row.id))
  const nodes = new Map<string, { note: string | null, label: string | null, children: Set<string> }>()
  const ensure = (id: string): { note: string | null, label: string | null, children: Set<string> } => {
    const existing = nodes.get(id)
    if (existing !== undefined)
      return existing
    const created = { note: null, label: null, children: new Set<string>() }
    nodes.set(id, created)
    return created
  }
  for (const row of rows) {
    const segments = row.id.split(':')
    // `workspace:<id>:data:/a/b` carries a path in its last segment; it is a leaf, not a branch.
    for (let depth = 1; depth <= segments.length; depth++) {
      const id = segments.slice(0, depth).join(':')
      const node = ensure(id)
      if (depth > 1)
        ensure(segments.slice(0, depth - 1).join(':')).children.add(id)
      if (depth === segments.length && known.has(row.id)) {
        node.note = row.note ?? null
        node.label = row.label ?? null
      }
    }
  }

  const roots = [...nodes.keys()].filter(id => !id.includes(':'))
  const write = (id: string, depth: number): void => {
    const node = nodes.get(id)
    if (node === undefined)
      return
    const padding = '  '.repeat(depth)
    // A label that only repeats the id's last segment (a data path, a workspace id) says nothing new.
    const label = node.label === null || node.label === id.split(':').at(-1) ? '' : `  ${dim(node.label)}`
    out(`${padding}${depth === 1 ? '' : '- '}${id}${label}${node.note === null ? '' : `  ${dim(`(${node.note})`)}`}\n`)
    for (const child of node.children)
      write(child, depth + 1)
  }
  for (const root of roots)
    write(root, 1)
}

function human(bytes: number): string {
  if (bytes < 1024)
    return `${bytes} B`
  if (bytes < 1024 * 1024)
    return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

async function livePanel(): Promise<(Runtime & { request: typeof requestControl }) | null> {
  const daemon = await import('#src/helpers/daemon')
  const runtime = daemon.readRuntime()
  if (runtime === null || !await daemon.runtimeIsAlive(runtime)) {
    if (runtime !== null && await daemon.runtimeIsGone(runtime))
      daemon.clearRuntime(runtime)
    return null
  }
  return Object.assign(runtime, { request: daemon.requestControl })
}

async function usesPanel(): Promise<boolean> {
  const daemon = await import('#src/helpers/daemon')
  const runtime = daemon.readRuntime()
  if (runtime === null || !await daemon.runtimeIsAlive(runtime))
    return false
  return (await daemon.probeRuntime(runtime)).reachable
}

function failWithAnswer(answer: { status: number, body: unknown }): never {
  const body = answer.body as { message?: string } | null
  if (body?.message !== undefined)
    fail(body.message)
  fail(`the panel answered ${answer.status}`)
}

/** What a `create`/`restore` acts on. There is no "neither flag" case: silence is refused, not read as "all". */
type Scope = { kind: 'all' } | { kind: 'include', ids: string[] }

type RestoreSource = { kind: 'name', name: string } | { kind: 'from', path: string }

/** `null` means "neither flag"; every other combination is decided here, before any panel lookup. */
function parseScope(all: boolean, raw: string | undefined): Scope | null {
  if (all && raw !== undefined)
    fail('--include and --all are exclusive — pass one or the other')
  if (all)
    return { kind: 'all' }
  if (raw === undefined)
    return null
  const ids = commaList(raw)
  if (ids.length === 0)
    fail('--include is empty — name the ids to act on, or pass --all for everything')
  return { kind: 'include', ids }
}

function flattenRows(rows: PlanItem[]): PlanRow[] {
  return rows.flatMap(row => [
    { id: row.id, label: row.label, note: row.note ?? null },
    ...(row.items ?? [])
      .filter(leaf => !(leaf.included === false && LEGACY_UNSET.test(leaf.id)))
      .map(leaf => ({ id: leaf.id, label: leaf.label, note: leaf.note ?? null })),
  ])
}

function filterEntries<T extends { id: string, items?: Array<{ id: string }> }>(entries: T[], scope: Scope, exclude: string[] | undefined): T[] {
  const unwanted = exclude ?? []
  const excluded = (id: string): boolean => unwanted.some(entry => id === entry || id.startsWith(`${entry}:`))
  // Upwards too: naming a leaf has to keep its parent entry in the plan.
  const named = (id: string): boolean => scope.kind === 'all'
    || scope.ids.some(entry => id === entry || id.startsWith(`${entry}:`) || entry.startsWith(`${id}:`))
  return entries
    .filter(entry => named(entry.id) && !excluded(entry.id))
    .map(entry => (entry.items === undefined
      ? entry
      : { ...entry, items: entry.items.filter(leaf => named(leaf.id) && !excluded(leaf.id)) }))
}

/** Refuse an id the plan does not have: the service silently ignores it, so a typo would exclude nothing. */
function assertKnown(ids: string[] | undefined, entries: PlanItem[], flag: string, action: 'create' | 'restore'): void {
  if (ids === undefined)
    return
  const unknown = unknownBackupIds(ids, entries)
  if (unknown.length > 0) {
    const hint = action === 'create'
      ? `\`backup create\` with no flags lists the ids`
      : `\`backup restore <name>\` with no --include/--exclude lists the ids the archive holds`
    fail(`${flag} names ${unknown.map(id => `"${id}"`).join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not in this plan — ${hint}`)
  }
}

function parseExclude(raw: string | undefined): string[] | undefined {
  if (raw === undefined)
    return undefined
  const ids = commaList(raw)
  if (ids.length === 0)
    fail('--exclude is empty — name the ids to leave out, or drop the flag')
  return ids
}

/** Neither flag given. The id list is best-effort, so the refusal does not depend on a panel being up. */
async function refuseWithoutScope(action: 'create' | 'restore', suffix: string): Promise<never> {
  const rows = await availableRows(action, suffix).catch(() => [] as PlanItem[])
  if (rows.length === 0)
    fail('name what to act on — pass --include <ids> or --all')
  // All of it on stderr, tree included: a `--json` caller reads stdout.
  process.stderr.write(`${paint('31', 'error')} name what to act on — pass --include <ids> or --all\n\n`)
  process.stderr.write('available (or narrow it):\n')
  printPlanTree(flattenRows(rows), text => process.stderr.write(text))
  process.stderr.write('\n--exclude <ids> leaves those out: --all --exclude global:secrets\n')
  process.exit(1)
}

async function availableRowsFromDisk(action: 'create' | 'restore', suffix: string): Promise<PlanItem[]> {
  try {
    const { service } = await offlineBackup()
    await service.warm()
    if (action === 'create')
      return service.selection().entries as unknown as PlanItem[]
    // A restore lists what the archive holds, not what this host declares.
    const query = new URLSearchParams(suffix.startsWith('?') ? suffix.slice(1) : suffix)
    const from = query.get('from')
    const name = query.get('name')
    const archive = from !== null && from.length > 0
      ? (fs.existsSync(from) && fs.statSync(from).isFile() ? from : null)
      : (name === null || name.length === 0 ? null : service.resolve(name))
    if (archive === null)
      return []
    const plan = await service.restore(archive, { confirm: false })
    return (plan.items ?? []).filter(item => item.selected !== false)
  }
  catch {
    return []
  }
}

async function availableRows(action: 'create' | 'restore', suffix: string): Promise<PlanItem[]> {
  // Not `livePanel()`: a hint must not `fail()` the process when the panel is down.
  const daemon = await import('#src/helpers/daemon')
  const runtime = daemon.readRuntime()
  if (runtime === null || !await daemon.runtimeIsAlive(runtime))
    return await availableRowsFromDisk(action, suffix)
  const path = action === 'create' ? '/_hh/backups' : '/_hh/backups/restore'
  const answer = await daemon.requestControl(runtime, `${path}${suffix}`, 120000)
  if (answer === null || answer.status !== 200)
    return []
  const body = answer.body as { entries?: PlanItem[], items?: PlanItem[] } | null
  return action === 'create' ? (body?.entries ?? []) : (body?.items ?? [])
}

function suffixOf(query: URLSearchParams): string {
  return query.size === 0 ? '' : `?${query.toString()}`
}

function withParam(suffix: string, key: string, value: string): string {
  return `${suffix}${suffix === '' ? '?' : '&'}${key}=${encodeURIComponent(value)}`
}

/**
 * Ask before writing. A session that cannot be asked is refused (exit 1), not a silent write or a
 * success, so a cron job without `--confirm` does not look like it took a backup.
 */
async function consent(question: string): Promise<boolean> {
  if (process.stdin.isTTY !== true)
    fail('not applied — this session cannot ask for consent; re-run with --confirm to apply (or --json to only read the plan)')
  if (await agreed(question)) {
    process.stdout.write('\n')
    return true
  }
  process.stdout.write('cancelled — nothing was written\n')
  return false
}

export async function runBackupList(json: boolean): Promise<void> {
  if (await usesPanel()) {
    const runtime = await livePanel()
    if (runtime !== null) {
      const answer = await runtime.request(runtime, '/_hh/backups', 30000, 'GET')
      if (answer === null)
        fail(`the control panel is not answering on ${runtime.probeUrl}`)
      if (answer.status !== 200)
        failWithAnswer(answer)
      printList(answer.body as { files?: BackupFileView[], dir?: string } | null, json)
      return
    }
  }
  const { service } = await offlineBackup()
  await service.warm()
  printList(service.selection(), json)
}

function printList(view: { files?: BackupFileView[], dir?: string } | null, json: boolean): void {
  const files = view?.files ?? []
  if (json) {
    printJson(view)
    return
  }
  if (files.length === 0) {
    process.stdout.write(`no backups yet — \`${invocation()} backup create --all\` takes one\n`)
    return
  }
  const noun = files.length === 1 ? 'archive' : 'archives'
  process.stdout.write(`${bold(String(files.length))} ${noun}${view?.dir === undefined ? '' : ` in ${dim(view.dir)}`}\n`)
  for (const file of files) {
    // Local time for a person; the archive name stays UTC because it is the retention key.
    const when = file.createdAt == null ? '' : formatDateTimeIso(file.createdAt)
    process.stdout.write(`  ${file.name.padEnd(36)} ${human(file.sizeBytes).padStart(8)}  ${dim(when)}${file.automatic ? dim(' auto') : ''}\n`)
    const copy = copyLine(file.copy)
    if (copy !== null)
      process.stdout.write(`    ${copy}\n`)
  }
}

/** Name the entries still running: a persistent entry outlives the panel. Warned, not refused. */
function warnRunning(entries: Array<{ workspaceId?: string, serverId?: string, id?: string }>): void {
  if (entries.length === 0)
    return
  const named = entries.map(entry => entry.serverId ?? entry.id ?? '').filter(name => name.length > 0)
  const isOne = named.length === 1
  process.stdout.write(`${dim(`! ${named.length} entr${isOne ? 'y is' : 'ies are'} still running (${named.join(', ')}) — its data may be captured mid-write`)}\n`)
}

/** One line per running entry whose declared data a restore replaces, grouped by entry. */
export function replacedUnderRunningLines(list: ReadonlyArray<{ workspaceId: string, serverId: string }>, applied: boolean): string[] {
  const labels = [...new Set(list.map(entry => entry.workspaceId === 'default' ? entry.serverId : `${entry.workspaceId}/${entry.serverId}`))]
  return labels.map(label => applied
    ? `! ${label} is running — its data was replaced under it; restart it`
    : `! ${label} is running — restoring replaces its data under it; restart it afterwards`)
}

export async function runBackupCreate(options: { password?: string, scope: Scope, exclude?: string[], confirm: boolean, json: boolean }): Promise<void> {
  const scope = options.scope
  const online = await usesPanel()

  const entries = await (async (): Promise<PlanItem[]> => {
    if (online) {
      const runtime = await livePanel()
      if (runtime !== null) {
        const answer = await runtime.request(runtime, '/_hh/backups', 120000)
        if (answer === null)
          fail(`the control panel is not answering on ${runtime.probeUrl}`)
        if (answer.status !== 200)
          failWithAnswer(answer)
        return (answer.body as { entries?: PlanItem[] } | null)?.entries ?? []
      }
    }
    const { service } = await offlineBackup()
    await service.warm()
    return service.selection().entries as unknown as PlanItem[]
  })()

  assertKnown(options.exclude, entries, '--exclude', 'create')
  assertKnown(scope.kind === 'include' ? scope.ids : undefined, entries, '--include', 'create')
  const wanted = filterEntries(entries, scope, options.exclude)

  if (!options.confirm) {
    if (options.json) {
      printJson({ action: 'create', apply: false, entries: wanted })
      return
    }
    process.stdout.write(`${bold('Plan')} — what a backup would capture; nothing has been written yet\n`)
    printPlanTree(flattenRows(wanted))
    if (wanted.length === 0) {
      process.stdout.write('  (nothing matched — check --include, or what the entries declare)\n')
      return
    }
    // From the state files either way: the panel's backup view has no per-entry running flag.
    warnRunning(await (await offlineBackup()).runningNow())
    if (!await consent('Take this backup?'))
      return
  }

  const include = scope.kind === 'include' ? scope.ids : undefined
  const exclude = options.exclude
  const created = await (async (): Promise<CreatedBody | null> => {
    if (online) {
      const runtime = await livePanel()
      if (runtime !== null) {
        const query = new URLSearchParams()
        if (include !== undefined)
          query.set('include', include.join(','))
        if (exclude !== undefined)
          query.set('exclude', exclude.join(','))
        const answer = await runtime.request(runtime, `/_hh/backups${withParam(suffixOf(query), 'confirm', 'true')}`, 600000, 'POST', undefined, passwordHeader(options.password))
        if (answer === null)
          fail(`the control panel is not answering on ${runtime.probeUrl}`)
        if (answer.status !== 200)
          failWithAnswer(answer)
        return answer.body as CreatedBody | null
      }
    }
    const { service } = await offlineBackup()
    await service.warm()
    // The off-site copy starts before `create` returns, and in its own process group.
    const release = exitOnSignals(() => service.dispose())
    const result = await service.create({ password: options.password, include, exclude })
    // An off-site copy is stopped its own way.
    release()
    if (!result.ok)
      fail(result.error ?? 'the backup failed')
    // No panel is up to finish an off-site copy, so this process does.
    if (service.view().offsite?.enabled === true)
      process.stderr.write(`${dim('the archive is written; copying it off the machine…')}\n`)
    await finishCopies(service, async () => {
      await (await import('#src/cli/audit')).auditCli('backup create', { id: result.file?.name })
    })
    const copy = service.list().find(file => file.name === result.file?.name)?.copy
    return { file: result.file === undefined ? undefined : { ...result.file, ...(copy === undefined ? {} : { copy }) }, ...(result.warnings === undefined ? {} : { warnings: result.warnings }) }
  })()

  const file = created?.file
  if (file === undefined)
    fail('the backup reported success but named no archive')
  const warnings = created?.warnings ?? []
  if (options.json) {
    printJson({ action: 'create', apply: true, file, ...(warnings.length === 0 ? {} : { warnings }) })
    return
  }
  process.stdout.write(`${green('backup created')} ${file.name} ${dim(`(${human(file.sizeBytes)})`)}\n`)
  const copy = copyLine(file.copy)
  if (copy !== null)
    process.stdout.write(`${copy}\n`)
  for (const warning of warnings)
    process.stderr.write(`warning: ${warning}\n`)
}

/**
 * Why a restore plan is not something to apply, or `null`. A refused archive answers an empty plan,
 * which must not read as "restored 0 items".
 */
function planRefusal(plan: RestoreOutcome | null): string | null {
  if (plan === null)
    return null
  if (plan.needsPassword === true) {
    const reason = plan.error ?? 'this backup is password-protected'
    return `${reason} — set HHOSTED_BACKUP_PASSWORD, or run it at a terminal to be asked`
  }
  if (plan.error !== undefined && plan.error.length > 0)
    return plan.error
  return null
}

function requireArchiveFile(file: string): void {
  // `existsSync` alone says yes to a directory.
  if (!fs.existsSync(file) || !fs.statSync(file).isFile())
    fail(`no file at ${file} — \`--from\` takes the path to an archive on this machine`)
}

export async function runBackupRestore(options: { name?: string, from?: string, password?: string, server?: ServerRef, scope: Scope, exclude?: string[], confirm: boolean, json: boolean }): Promise<void> {
  const scope = options.scope
  const online = await usesPanel()

  /**
   * A name (an allowlist entry) or a `--from` path, never both. The path is resolved against this
   * process's cwd, not the panel's.
   */
  const source: RestoreSource = options.from !== undefined
    ? { kind: 'from', path: resolveUserPath(options.from) }
    : { kind: 'name', name: options.name ?? '' }
  const label = source.kind === 'from' ? path.basename(source.path) : source.name

  // Checked here even when the panel is up, so a missing path reads as a typo, not a bad archive.
  if (source.kind === 'from')
    requireArchiveFile(source.path)

  const service = online ? null : (await offlineBackup()).service
  if (service !== null) {
    await service.warm()
    exitOnSignals()
  }

  // Read at each call: the password may be asked for after the first plan.
  const restoreOptions = (confirm: boolean) => ({
    confirm,
    password: options.password,
    server: options.server,
    include: scope.kind === 'include' ? scope.ids : undefined,
    exclude: options.exclude,
  })

  const readPlan = async (): Promise<RestoreOutcome | null> => {
    if (service !== null) {
      if (source.kind === 'from')
        return await service.restore(source.path, restoreOptions(false))
      const archive = service.resolve(source.name)
      // The name is an allowlist entry, not a path; point at `--from` for a file elsewhere.
      if (archive === null)
        fail(`no backup named "${source.name}" in ${service.directory} — a restore takes the archive's file name, not a path; pass --from <path> to read the file where it is, or copy it into that directory (\`${invocation()} backup list\` shows what is there)`)
      return await service.restore(archive, restoreOptions(false))
    }
    const runtime = await livePanel()
    if (runtime === null)
      fail(`the control panel is not answering — try again once it is up`)
    const base = restoreQuery(source, options, scope)
    const answer = await runtime.request(runtime, `/_hh/backups/restore${suffixOf(base)}`, 120000, 'POST', undefined, passwordHeader(options.password))
    if (answer === null)
      fail(`the control panel is not answering at ${runtime.probeUrl}`)
    if (answer.status === 400 && options.server !== undefined && runtime.version !== appVersion())
      fail(outdatedPanel(runtime))
    if (answer.status !== 200)
      failWithAnswer(answer)
    return answer.body as RestoreOutcome | null
  }
  let plan = await readPlan()
  // An encrypted archive and nothing to unlock it with: ask, when there is someone to ask.
  if (plan?.needsPassword === true && options.password === undefined && !options.json && process.stdin.isTTY === true) {
    options.password = await promptHidden(`Password for ${label}: `)
    plan = await readPlan()
  }

  // A `--json` caller gets the plan (with the reason) and a non-zero exit.
  const refused = planRefusal(plan)
  if (refused !== null) {
    if (options.json)
      printJson({ action: 'restore', apply: false, name: label, error: refused })
    fail(refused)
  }

  // `--include` narrows the selection, not the list.
  const items = (plan?.items ?? []).filter(item => item.selected !== false)
  const archiveItems = plan?.items ?? []
  assertKnown(options.exclude, archiveItems, '--exclude', 'restore')
  if (scope.kind === 'include')
    assertKnown(scope.ids, archiveItems, '--include', 'restore')

  if (options.json && !options.confirm) {
    printJson({ action: 'restore', apply: false, name: label, items, skipped: (plan?.skipped ?? []) })
    return
  }

  if (!options.json) {
    // With `--confirm` the header must not claim nothing was written.
    process.stdout.write(options.confirm
      ? `${bold('Plan')} for ${label} — applying it now\n`
      : `${bold('Plan')} for ${label} — nothing has been written yet\n`)
    printPlanTree(items.map(item => ({ id: item.id, label: item.label, note: item.note ?? null })))
    if (!options.confirm) {
      for (const note of (plan?.skipped ?? []))
        process.stdout.write(`  ${dim('!')} ${note}\n`)
      for (const line of replacedUnderRunningLines(plan?.replacedUnderRunning ?? [], false))
        process.stdout.write(`  ${paint('33', line)}\n`)
    }
    if (items.length === 0) {
      process.stdout.write('  (nothing to restore — check --include, or what this host declares)\n')
      return
    }
  }

  if (!options.confirm && !await consent(`Restore these ${items.length} item(s) over this host?`))
    return

  // No lock here: `BackupService.restore` takes it on apply.
  const outcome = await (async (): Promise<RestoreOutcome> => {
    if (service !== null) {
      const archive = source.kind === 'from' ? source.path : service.resolve(source.name)!
      const result = await service.restore(archive, restoreOptions(true))
      const refused = planRefusal(result) !== null
      // One that stopped part way wrote something too.
      if (!refused || result.applied.length > 0)
        await (await import('#src/cli/audit')).auditCli('backup restore', { id: path.basename(archive), ...(refused ? { outcome: 'failed' } : {}) })
      return { ...result, items: (result.items ?? []).filter(item => item.selected !== false) }
    }
    const runtime = await livePanel()
    if (runtime === null)
      fail('the control panel stopped answering — nothing further was written')
    const base = restoreQuery(source, options, scope)
    const answer = await runtime.request(runtime, `/_hh/backups/restore${withParam(suffixOf(base), 'confirm', 'true')}`, 600000, 'POST', undefined, passwordHeader(options.password))
    if (answer === null)
      fail(`the control panel is not answering at ${runtime.probeUrl}`)
    if (answer.status !== 200)
      failWithAnswer(answer)
    const result = answer.body as RestoreOutcome | null
    return {
      ...result,
      items: (result?.items ?? plan?.items ?? []).filter(item => item.selected !== false),
      ...(result?.hooks === undefined && plan?.hooks !== undefined ? { hooks: plan.hooks } : {}),
    }
  })()

  const applyRefused = planRefusal(outcome)
  if (applyRefused !== null) {
    if (options.json)
      printJson({ action: 'restore', apply: true, name: label, error: applyRefused })
    fail(applyRefused)
  }

  const applied = (outcome.items ?? []).filter(item => item.selected !== false)
  const hooks = (outcome.hooks ?? []).filter(hook => hook.action === 'load')
  // The apply's skips, not the plan's: a dump with no `load` hook is only discovered here.
  const notes = outcome.skipped ?? []

  if (options.json) {
    printJson({
      action: 'restore',
      apply: true,
      name: label,
      items: applied,
      hooks,
      skipped: notes,
      ...(outcome.restartRequired === true ? { restartRequired: true } : {}),
      ...((outcome.createdWorkspaces ?? []).length === 0 ? {} : { createdWorkspaces: outcome.createdWorkspaces }),
      ...((outcome.replacedUnderRunning ?? []).length === 0 ? {} : { replacedUnderRunning: outcome.replacedUnderRunning }),
    })
    return
  }
  if (applied.length === 0)
    process.stdout.write(`${green('restored')} nothing — the archive carried no item this host can take\n`)
  else
    process.stdout.write(`${green('restored')} ${applied.length} ${applied.length === 1 ? 'item' : 'items'} from ${label}\n`)
  for (const hook of hooks)
    // "staged", not "ran": the hook runs on the entry's next start.
    process.stdout.write(`  ${dim(`load ${hook.serverId}: ${hook.output ?? 'staged'}`)}\n`)
  for (const note of notes)
    process.stdout.write(`  ${dim('!')} ${note}\n`)
  if (outcome.restartRequired === true)
    process.stdout.write(`  ${dim(`! the panel's listener changed — restart it so it binds where the archive says (\`${invocation()} restart\`)`)}\n`)
  for (const line of replacedUnderRunningLines(outcome.replacedUnderRunning ?? [], true))
    process.stdout.write(`  ${paint('33', line)}\n`)
  if ((outcome.createdWorkspaces ?? []).length > 0)
    process.stdout.write(`  ${dim(`! created ${outcome.createdWorkspaces!.join(', ')}, which this host did not have`)}\n`)
  if (service !== null)
    process.stdout.write(dim(`the panel is not running, so nothing was reloaded — the next \`${invocation()} up\` reads what was restored\n`))
}

const BACKUP_PASSWORD_ENV = 'HHOSTED_BACKUP_PASSWORD'

/** The password rides in a header: a query string is logged and visible to anything that reads URLs. */
function passwordHeader(password: string | undefined): Record<string, string> {
  return password === undefined || password.length === 0 ? {} : { 'x-home-hosted-backup-password': password }
}

/**
 * The archive password, kept out of shell history and `ps`: `HHOSTED_BACKUP_PASSWORD`, or a no-echo
 * prompt when one is `required`. `--password <text>` still works, with a warning.
 */
async function backupPassword(flag: string | undefined, required: boolean): Promise<string | undefined> {
  if (flag !== undefined && flag.length > 0) {
    process.stderr.write(`${paint('33', 'note')} --password is visible in shell history and the process list — set ${BACKUP_PASSWORD_ENV}, or use --encrypt to be asked\n`)
    return flag
  }
  const fromEnv = process.env[BACKUP_PASSWORD_ENV]
  if (fromEnv !== undefined && fromEnv.length > 0)
    return fromEnv
  if (!required)
    return undefined
  if (process.stdin.isTTY !== true)
    fail(`the password is asked for at a terminal — set ${BACKUP_PASSWORD_ENV} for a script`)
  const first = await promptHidden('Backup password: ')
  if (first.length === 0)
    fail('an empty password encrypts nothing')
  if (await promptHidden('Repeat it: ') !== first)
    fail('the passwords do not match')
  return first
}

/** One builder, so the plan and the apply ask about the same items. */
function restoreQuery(source: RestoreSource, options: { exclude?: string[], server?: ServerRef }, scope: Scope): URLSearchParams {
  const base = source.kind === 'from'
    ? new URLSearchParams({ from: source.path })
    : new URLSearchParams({ name: source.name })
  if (scope.kind === 'include')
    base.set('include', scope.ids.join(','))
  if (options.exclude !== undefined)
    base.set('exclude', options.exclude.join(','))
  if (options.server !== undefined)
    base.set('server', options.server.id)
  if (options.server?.workspaceId !== undefined)
    base.set('workspace', options.server.workspaceId)
  return base
}

type BackupAction = 'list' | 'create' | 'restore' | 'test' | 'copy' | 'password' | 'rm'
type BackupFlag = 'target' | 'unset' | 'from' | 'server' | 'workspace' | 'password' | 'encrypt' | 'include' | 'exclude' | 'all' | 'confirm' | 'yes' | 'json'

const HONOURED: Record<BackupAction, ReadonlySet<BackupFlag>> = {
  list: new Set(['json']),
  create: new Set(['password', 'encrypt', 'include', 'exclude', 'all', 'confirm', 'json']),
  restore: new Set(['target', 'from', 'server', 'workspace', 'password', 'include', 'exclude', 'all', 'confirm', 'json']),
  test: new Set(['target', 'from', 'password', 'json']),
  copy: new Set(['target', 'json']),
  password: new Set(['unset', 'json']),
  rm: new Set(['target', 'yes', 'json']),
}

export function unhonouredBackupFlag(action: BackupAction, given: Partial<Record<BackupFlag, unknown>>): string | null {
  for (const flag of Object.keys(given) as BackupFlag[]) {
    if (given[flag] === undefined || HONOURED[action].has(flag))
      continue
    if (flag === 'target')
      return `\`backup ${action}\` takes no archive name ("${String(given.target)}") — only restore, test, copy and rm read one`
    return `--${flag} does nothing for \`backup ${action}\` — drop it`
  }
  return null
}

function refuseUnhonouredFlags(action: BackupAction, args: Partial<Record<BackupFlag, unknown>>): void {
  const given: Partial<Record<BackupFlag, unknown>> = {}
  for (const flag of ['target', 'unset', 'from', 'server', 'workspace', 'password', 'encrypt', 'include', 'exclude', 'all', 'confirm', 'yes', 'json'] as const) {
    const value = args[flag]
    if (value !== undefined && value !== '')
      given[flag] = value
  }
  const problem = unhonouredBackupFlag(action, given)
  if (problem !== null)
    fail(problem)
}

async function runBackupRemove(name: string, yes: boolean, json: boolean): Promise<void> {
  if (!await confirmed(`delete backup archive ${name}`, yes))
    fail('nothing removed')
  const live = await panelApi('DELETE', `/api/backups/${encodeURIComponent(name)}`)
  if (live !== null) {
    const body = answered(live)
    if (json)
      return printJson({ ok: true, name, files: body.files })
    process.stdout.write(`${green('removed')} backup ${name}\n`)
    return
  }
  const { service } = await offlineBackup()
  if (!service.remove(name))
    fail(`unknown backup "${name}" — \`${invocation()} backup list\` shows them`)
  if (json)
    return printJson({ ok: true, name, files: service.list() })
  process.stdout.write(`${green('removed')} backup ${name}\n`)
}

/** The server `restore --server` names. The id is plain, as for every command that changes something. */
function serverOf({ server, workspace }: { server?: string, workspace?: string }): ServerRef | undefined {
  const workspaceId = workspace === undefined || workspace.length === 0 ? undefined : workspace
  if (server === undefined) {
    if (workspaceId !== undefined)
      fail('--workspace says where --server is — name the server too')
    return undefined
  }
  const id = plainId(server, 'backup restore … --server')
  if (id.length === 0)
    fail('--server is empty — name the server to restore')
  return { id, ...(workspaceId === undefined ? {} : { workspaceId }) }
}

export const backupCommand = defineCommand({
  meta: { name: 'backup' },
  args: {
    // citty reads positionals by name, in this order.
    action: { type: 'positional', description: 'list|ls (default) | create | restore | test | copy | rm | password', required: false },
    target: { type: 'positional', description: 'the archive name, for restore, test, copy and rm', required: false },
    unset: { type: 'boolean', description: 'password: forget the stored one' },
    from: { type: 'string', description: 'restore or test this archive file anywhere on the machine, instead of a name in the backups directory' },
    password: { type: 'string', description: 'deprecated: visible in shell history and `ps` — use HHOSTED_BACKUP_PASSWORD or --encrypt' },
    encrypt: { type: 'boolean', description: 'create: encrypt the archive with a password asked for without echo' },
    include: { type: 'string', description: 'comma-separated item ids to act on' },
    server: { type: 'string', description: 'restore: only this server — its entry, secret values and data; every other server stays as it is' },
    workspace: { type: 'string', alias: 'w', description: 'restore --server: the workspace it is in, when the archive has the id in more than one' },
    exclude: { type: 'string', description: 'comma-separated item ids to leave out, applied after --include' },
    all: { type: 'boolean', description: 'act on everything, rather than naming ids' },
    confirm: { type: 'boolean', description: 'apply without asking (a restore writes over live data)' },
    yes: { type: 'boolean', alias: 'y', description: 'rm: delete without asking' },
    json: { type: 'boolean', description: 'print the plan or the result as JSON' },
  },
  async run({ args }) {
    try {
      const rawAction = args.action === undefined || args.action.length === 0 ? 'list' : args.action
      const action = rawAction === 'ls' ? 'list' : rawAction
      if (action !== 'list' && action !== 'create' && action !== 'restore' && action !== 'test' && action !== 'copy' && action !== 'password' && action !== 'rm')
        fail(`unknown action "${rawAction}" — use list, ls, create, restore, test, copy, rm or password`)
      refuseUnhonouredFlags(action, args)
      if (action === 'rm') {
        const name = args.target ?? ''
        if (name.length === 0)
          fail(`rm needs an archive name — \`${invocation()} backup ls\` shows them`)
        return await runBackupRemove(name, args.yes === true, args.json === true)
      }
      if (action === 'copy') {
        const name = args.target ?? ''
        if (name.length === 0)
          fail(`copy needs an archive name — \`${invocation()} backup list\` shows them`)
        return await runBackupCopy(name, args.json === true)
      }
      if (action === 'password') {
        return await runBackupPassword(args.unset === true ? null : (await backupPassword(undefined, true))!, args.json === true)
      }
      const parsed = action === 'create' || action === 'restore' ? parseScope(args.all === true, args.include) : null
      const exclude = action === 'create' || action === 'restore' ? parseExclude(args.exclude) : undefined
      if (action === 'list') {
        await runBackupList(args.json === true)
      }
      else if (action === 'create') {
        const scope = parsed ?? await refuseWithoutScope('create', '')
        await runBackupCreate({
          password: await backupPassword(args.password, args.encrypt === true),
          scope,
          exclude,
          confirm: args.confirm === true,
          json: args.json === true,
        })
      }
      else {
        const from = args.from !== undefined && args.from.length > 0 ? args.from : undefined
        const name = args.target !== undefined && args.target.length > 0 ? args.target : undefined
        if (from !== undefined && name !== undefined)
          fail('pass an archive name or --from <path>, not both — they name two different archives')
        if (from === undefined && name === undefined)
          fail(`${action} needs an archive — a name (\`backup list\` shows them), or --from <path> for a file anywhere on this machine`)
        if (action === 'test') {
          if (from !== undefined)
            requireArchiveFile(resolveUserPath(from))
          return await runBackupTest({
            ...(from === undefined ? { name } : { from: resolveUserPath(from) }),
            password: await backupPassword(args.password, false),
            json: args.json === true,
          })
        }
        const suffix = from !== undefined
          ? `?from=${encodeURIComponent(resolveUserPath(from))}`
          : `?name=${encodeURIComponent(name!)}`
        // A file question before a scope question.
        if (from !== undefined && parsed === null)
          requireArchiveFile(resolveUserPath(from))
        const server = serverOf(args)
        if (server !== undefined && parsed !== null)
          fail(`--server restores all of that server's parts — leave --${parsed.kind} out, and use --exclude to keep one part as it is`)
        const scope: Scope = server !== undefined ? { kind: 'all' } : parsed ?? await refuseWithoutScope('restore', suffix)
        await runBackupRestore({
          ...(name === undefined ? {} : { name }),
          ...(from === undefined ? {} : { from }),
          password: await backupPassword(args.password, false),
          ...(server === undefined ? {} : { server }),
          scope,
          exclude,
          confirm: args.confirm === true,
          json: args.json === true,
        })
      }
    }
    catch (error) {
      fail(errorMessage(error))
    }
  },
})
