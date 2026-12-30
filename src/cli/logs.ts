import type { LogFilter, LogRow, LogSource } from '#src/services/log-search'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { defineCommand } from 'citty'
import { parseEntryRef } from '#src/cli/entry-ref'
import { bold, confirmed, dim, fail, green, printJson, refusal } from '#src/cli/io'
import { parseLogFilter } from '#src/cli/log-filter'
import { requirePanelApi, requirePanelText } from '#src/cli/panel-api'
import { resolveUserPath } from '#src/helpers/paths'
import { matchesLog, searchLogs } from '#src/services/log-search'
import { errorMessage } from '#src/shared/error-message'
import { formatBytes, formatDateTimeIso } from '#src/shared/ui-format'

/** `logs` answers "what has the panel been saying" — the file `up` redirects it into. */

export const logsArgs = {
  id: { type: 'positional', required: false, description: 'show one server\'s own log (<id> or <workspace>/<id>) instead of the panel console' },
  all: { type: 'boolean', description: 'every server\'s and job\'s log at once, in every workspace (or the one --workspace names)' },
  files: { type: 'boolean', description: 'list on-disk log files and rotations for a workspace' },
  file: { type: 'string', description: 'read or export one rotated log file for <id>' },
  out: { type: 'string', description: 'with --file: write the rotated log file to this path instead of stdout' },
  clear: { type: 'boolean', description: 'clear the in-memory log buffer for <id> (add --persisted to delete persisted log files too)' },
  persisted: { type: 'boolean', description: 'with --clear: also delete persisted log files on disk' },
  yes: { type: 'boolean', alias: 'y', description: 'with --clear --persisted: delete without asking' },
  lines: { type: 'string', description: 'how many lines to show: a count of at least 1 (default 50), or `all`' },
  search: { type: 'string', description: 'only lines containing this text, upper or lower case' },
  stream: { type: 'string', description: 'only one stream: stdout, stderr or system' },
  since: { type: 'string', description: 'only lines since an age (30m, 2h, 3d) or an ISO date' },
  timestamps: { type: 'boolean', description: 'put each line\'s date and time before it' },
  follow: { type: 'boolean', description: 'keep printing as the panel writes (like tail -f)' },
  json: { type: 'boolean', description: 'print machine-readable JSON' },
  workspace: { type: 'string', alias: 'w', description: 'the workspace the server is in (default: the panel\'s default workspace)' },
} as const

const DEFAULT_LINES = 50

/** Exists but cannot be read; `readLog` folds that into "nothing there". A missing log is normal. */
function isUnreadable(file: string): boolean {
  try {
    fs.accessSync(file, fs.constants.R_OK)
    return false
  }
  catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

/** `--lines`: a whole decimal count ≥ 1, or `all` (→ `0`, "the whole log"). Anything else is refused. */
export function parseLines(raw: string | undefined): { lines: number } | { error: string } {
  if (raw === undefined)
    return { lines: DEFAULT_LINES }
  const trimmed = raw.trim()
  if (trimmed.toLowerCase() === 'all')
    return { lines: 0 }
  const parsed = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) : Number.NaN
  if (!Number.isSafeInteger(parsed) || parsed < 1)
    return { error: `--lines takes a whole number of at least 1, or \`all\` — got "${raw}"` }
  return { lines: parsed }
}

export interface LogTarget {
  file: string
  workspaceId?: string
  serverId?: string
}

/**
 * The panel's own console, or one server's JSONL log, readable with no answering panel. An omitted
 * `--workspace` resolves through the panel's default-workspace rule.
 */
async function resolveTarget(input: { id?: string, workspace?: string }): Promise<LogTarget | { error: string }> {
  const { daemonLogPath, workspaceLogsDir, workspacesPath } = await import('#src/helpers/paths')
  if (input.id === undefined)
    return { file: daemonLogPath }

  // Checked before a path is made of it: an id is a file name here, and `../../x` reads another file.
  const ref = parseEntryRef(input.id, input.workspace)
  if ('error' in ref)
    return ref
  const workspaceId = ref.workspace ?? await defaultWorkspace(workspacesPath)
  return { file: path.join(workspaceLogsDir(workspaceId), `${ref.id}.log`), workspaceId, serverId: ref.id }
}

async function defaultWorkspace(registryFile: string): Promise<string> {
  const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
  return readDefaultWorkspaceId(registryFile)
}

/**
 * Refuses an id the config does not declare — unless a log for it is on disk, since a removed
 * server's log is the one most wanted. Returns whether it refused. "Cannot tell" (no or broken
 * config) is not a refusal.
 */
async function refuseUnknownServer(target: LogTarget, json: boolean): Promise<boolean> {
  const { serverId, workspaceId } = target
  if (serverId === undefined || workspaceId === undefined)
    return false

  const { workspaceServersPath, workspacesPath } = await import('#src/helpers/paths')
  const { readDeclaredServerIds } = await import('#src/config/server-ids')
  const { logExists } = await import('#src/helpers/daemon-log')
  const { nearestWord } = await import('#src/cli/nearest')

  // An unknown workspace is refused too, unless a log is on disk.
  if (!logExists(target.file)) {
    const { readWorkspaceIds } = await import('#src/config/workspace-ids')
    const known = readWorkspaceIds(workspacesPath)
    if (known !== null && !known.includes(workspaceId)) {
      const suggestion = nearestWord(workspaceId, known)
      refusal(`unknown workspace "${workspaceId}"${suggestion === null ? '' : ` — did you mean \`${suggestion}\`?`} (${workspacesPath})`)
      process.exitCode = 1
      return true
    }
  }

  const declared = readDeclaredServerIds(workspaceServersPath(workspaceId))
  if (declared === null || declared.includes(serverId))
    return false

  // A file on disk is always read; the note says the entry is gone.
  if (logExists(target.file)) {
    if (!json)
      process.stderr.write(`${dim(`${workspaceId}/${serverId} is not in servers.config.json any more — reading the log it left behind`)}\n`)
    return false
  }

  const suggestion = nearestWord(serverId, declared)
  const elsewhere = await workspacesDeclaring(serverId)
  // Names the config file, not `usage`, which needs an answering panel.
  const hint = elsewhere.length > 0
    ? `it is in ${elsewhere.map(other => `\`${other}/${serverId}\``).join(' and ')}`
    : suggestion === null
      ? `it is not in ${workspaceServersPath(workspaceId)}`
      : `did you mean \`${suggestion}\`? (${workspaceServersPath(workspaceId)})`
  // `{ lines: [] }` would be the empty success this refusal exists to stop.
  refusal(`unknown server "${serverId}" in workspace "${workspaceId}" — ${hint}`)
  process.exitCode = 1
  return true
}

/** Best effort, from the files: every workspace that declares this id. */
async function workspacesDeclaring(serverId: string): Promise<string[]> {
  const { workspaceServersPath, workspacesPath } = await import('#src/helpers/paths')
  const { readDeclaredServerIds } = await import('#src/config/server-ids')
  const { readWorkspaceIds } = await import('#src/config/workspace-ids')
  return (readWorkspaceIds(workspacesPath) ?? []).filter(id => readDeclaredServerIds(workspaceServersPath(id))?.includes(serverId) === true)
}

export interface LogsInput {
  id?: string
  all?: boolean
  files?: boolean
  file?: string
  out?: string
  clear?: boolean
  persisted?: boolean
  yes?: boolean
  lines?: string
  search?: string
  stream?: string
  since?: string
  timestamps?: boolean
  follow?: boolean
  json?: boolean
  workspace?: string
}

/** The flags as this target can honour them, or why it cannot. */
function readFilter(input: LogsInput, isServerLog: boolean): LogFilter | { error: string } {
  if (!isServerLog) {
    const flag = input.stream !== undefined ? '--stream' : input.since !== undefined ? '--since' : input.timestamps === true ? '--timestamps' : null
    if (flag !== null)
      return { error: `${flag} needs a server id — the panel console is plain text, with no stream or time per line` }
  }
  if (input.timestamps === true && input.json === true)
    return { error: '--timestamps is for text — with --json every line already carries its `ts`' }
  if (input.since !== undefined && input.follow === true)
    return { error: '--follow shows what is written from now on, so it takes no --since — use --lines for the lines before it' }
  return parseLogFilter(input)
}

/** Lines read of each log for `--all`: far more than the panel's search, yet never a gigabyte at once. */
const ALL_DEPTH = 100_000

/** The logs a workspace has on disk, a removed entry's included. */
async function logsOnDisk(workspaceId: string): Promise<LogSource[]> {
  const { workspaceJobsLogsDir, workspaceLogsDir } = await import('#src/helpers/paths')
  const { LogFiles } = await import('#src/services/log-files')
  return ([['server', workspaceLogsDir(workspaceId)], ['job', workspaceJobsLogsDir(workspaceId)]] as const).flatMap(([kind, dir]) => {
    // Every rotation on disk is read, whatever the panel would keep now.
    const files = new LogFiles(dir, () => ({ persist: true, maxBytes: Number.MAX_SAFE_INTEGER, keep: Number.MAX_SAFE_INTEGER }))
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.log')).sort() : []
    return names.map((name): LogSource => {
      const id = name.slice(0, -'.log'.length)
      return { workspaceId, kind, id, read: count => files.readTail(id, count) }
    })
  })
}

/** `logs --all`: the newest matching lines of every log, in the order they were written. Answers the refusal, if any. */
async function runAllLogs(input: LogsInput, lines: number): Promise<string | null> {
  if (input.id !== undefined)
    return '--all reads every log, so it takes no id'
  if (input.follow === true)
    return '--follow watches one log, so it goes with an id and not with --all'
  const filter = parseLogFilter(input)
  if ('error' in filter)
    return filter.error
  const { workspacesPath } = await import('#src/helpers/paths')
  const { readWorkspaceIds } = await import('#src/config/workspace-ids')
  const known = readWorkspaceIds(workspacesPath) ?? ['default']
  const asked = input.workspace?.trim()
  if (asked && !known.includes(asked))
    return `unknown workspace "${asked}" (known: ${known.join(', ')})`

  const sources = (await Promise.all((asked ? [asked] : known).map(logsOnDisk))).flat()
  const found = await searchLogs(sources, filter, { limit: lines === 0 ? Number.MAX_SAFE_INTEGER : lines, depth: ALL_DEPTH })
  if (input.json === true) {
    printJson(found)
    return null
  }
  if (found.lines.length === 0) {
    process.stdout.write(`${dim(sources.length === 0 ? 'no logs yet' : `no line matches in ${sources.length} logs`)}\n`)
    return null
  }
  if (found.matched > found.lines.length)
    process.stdout.write(`${dim(`the last ${found.lines.length} of ${found.matched} lines`)}\n`)
  for (const { workspaceId, kind, id, ts, stream, text } of found.lines)
    process.stdout.write(`${dim(formatDateTimeIso(ts))} ${bold(`${workspaceId}/${id}`)}${dim(`${kind === 'job' ? ' (job)' : ''}${stream === 'stdout' ? '' : ` [${stream}]`}`)} ${text}\n`)
  return null
}

async function runLogFiles(input: LogsInput): Promise<void> {
  if (input.id !== undefined)
    fail('--files lists every server in a workspace, so pass no id')
  const result = await requirePanelApi('GET', '/api/logs', {
    why: 'the panel tracks persisted log rotations',
    query: { workspace: input.workspace },
  }) as { servers: Array<{ serverId: string, status: string, files: Array<{ name: string, bytes: number }> }> }
  if (input.json === true)
    return printJson(result)
  if (result.servers.length === 0) {
    process.stdout.write(`${dim('no servers in this workspace')}\n`)
    return
  }
  for (const server of result.servers) {
    const names = server.files.length === 0 ? dim('none') : server.files.map(f => `${f.name} (${formatBytes(f.bytes)})`).join(', ')
    process.stdout.write(`${bold(server.serverId)} (${server.status}) — ${names}\n`)
  }
}

async function runLogDownload(input: LogsInput): Promise<void> {
  if (!input.id)
    fail('--file needs a server id (<id> or <workspace>/<id>)')
  const ref = parseEntryRef(input.id, input.workspace)
  if ('error' in ref)
    fail(ref.error)
  const text = await requirePanelText(`/api/logs/${encodeURIComponent(ref.id)}/download`, {
    why: 'the panel serves rotated log files',
    query: { workspace: ref.workspace, file: input.file },
  })
  if (input.out !== undefined && input.out.trim().length > 0) {
    const dest = resolveUserPath(input.out.trim())
    fs.writeFileSync(dest, text, 'utf8')
    if (input.json === true)
      return printJson({ ok: true, id: ref.id, workspaceId: ref.workspace ?? 'default', file: input.file, out: dest, bytes: Buffer.byteLength(text, 'utf8') })
    process.stdout.write(`${green('saved')} ${input.file} → ${dest}\n`)
    return
  }
  if (input.json === true)
    return printJson({ id: ref.id, ...(ref.workspace ? { workspaceId: ref.workspace } : {}), file: input.file, content: text })
  process.stdout.write(text)
}

async function runLogClear(input: LogsInput): Promise<void> {
  if (!input.id)
    fail('--clear needs a server id (<id> or <workspace>/<id>)')
  const ref = parseEntryRef(input.id, input.workspace)
  if ('error' in ref)
    fail(ref.error)
  if (input.persisted === true) {
    if (!await confirmed(`delete persisted log files for ${ref.workspace ? `${ref.workspace}/` : ''}${ref.id}`, input.yes === true))
      fail('nothing deleted')
  }
  await requirePanelApi('POST', `/api/servers/${encodeURIComponent(ref.id)}/clear-logs`, {
    why: 'the panel owns the server\'s in-memory log buffer',
    query: { workspace: ref.workspace },
    about: { kind: 'server', id: ref.id, command: 'logs' },
  })
  if (input.persisted === true) {
    await requirePanelApi('DELETE', `/api/logs/${encodeURIComponent(ref.id)}`, {
      why: 'the panel manages persisted log files',
      query: { workspace: ref.workspace },
      about: { kind: 'server', id: ref.id, command: 'logs' },
    })
  }
  if (input.json === true)
    return printJson({ ok: true, id: ref.id, ...(ref.workspace ? { workspaceId: ref.workspace } : {}), clearedBuffer: true, clearedPersisted: input.persisted === true })
  process.stdout.write(`${green('cleared')} ${input.persisted === true ? 'buffered and persisted logs' : 'buffered logs'} for ${ref.id}\n`)
}

function rejectStreamFilters(mode: string, input: LogsInput): void {
  const unsupported = [
    input.lines !== undefined ? '--lines' : null,
    input.search !== undefined ? '--search' : null,
    input.stream !== undefined ? '--stream' : null,
    input.since !== undefined ? '--since' : null,
    input.timestamps === true ? '--timestamps' : null,
    input.follow === true ? '--follow' : null,
  ].filter((flag): flag is string => flag !== null)
  if (unsupported.length > 0)
    fail(`${unsupported.join(', ')} cannot be combined with ${mode}`)
}

export async function runLogs(input: LogsInput): Promise<void> {
  const modes = [input.files === true, input.file !== undefined, input.clear === true, input.all === true].filter(Boolean).length
  if (modes > 1)
    fail('use only one of --files, --file, --clear or --all at a time')
  if (input.out !== undefined && input.file === undefined)
    fail('--out only works with --file <name>')
  if (input.persisted === true && input.clear !== true)
    fail('--persisted only works with --clear')
  if (input.yes === true && input.clear !== true)
    fail('--yes only works with --clear --persisted')
  if (input.files === true) {
    rejectStreamFilters('--files', input)
    return runLogFiles(input)
  }
  if (input.file !== undefined) {
    rejectStreamFilters('--file', input)
    return runLogDownload(input)
  }
  if (input.clear === true) {
    rejectStreamFilters('--clear', input)
    return runLogClear(input)
  }

  const { followLog, logLines, readLog } = await import('#src/helpers/daemon-log')
  const refuse = (message: string): void => {
    refusal(message)
    process.exitCode = 1
  }
  const count = parseLines(input.lines)
  if ('error' in count)
    return refuse(count.error)
  const lines = count.lines
  if (input.all === true) {
    const problem = await runAllLogs(input, lines)
    return problem === null ? undefined : refuse(problem)
  }
  const target = await resolveTarget({ id: input.id, workspace: input.workspace })
  if ('error' in target)
    return refuse(target.error)
  const logPath = target.file
  const isServerLog = target.serverId !== undefined
  const filter = readFilter(input, isServerLog)
  if ('error' in filter)
    return refuse(filter.error)
  const filtered = Object.keys(filter).length > 0

  if (await refuseUnknownServer(target, input.json === true))
    return

  const accepts = (raw: string): boolean => !filtered || matchesLog(readRow(raw, isServerLog), filter)
  // `--json` hands back the stored record; only the human form is rendered.
  const render = (raw: string): string => {
    const row = readRow(raw, isServerLog)
    return input.timestamps === true && row.ts !== undefined ? `${dim(formatDateTimeIso(row.ts))} ${row.text}` : row.text
  }
  /** Filter first, then keep the last lines: "the last 50 errors", not "the errors in the last 50 lines". */
  const readMatching = (end?: number): { lines: string[], matched: number } => {
    const kept: string[] = []
    let matched = 0
    for (const raw of logLines(logPath, end)) {
      if (!accepts(raw))
        continue
      matched += 1
      kept.push(raw)
      // Trimmed in batches, so memory is bounded without a shift per line.
      if (lines > 0 && kept.length >= lines * 2)
        kept.splice(0, kept.length - lines)
    }
    return { lines: lines > 0 ? kept.slice(-lines) : kept, matched }
  }

  if (input.follow === true) {
    const opening = filtered ? (end: number) => readMatching(end).lines : undefined
    if (input.json !== true && !isServerLog && !filtered) {
      await followLog(logPath, lines, chunk => process.stdout.write(chunk))
      return
    }
    // A stream has no single document: `--follow --json` is NDJSON, each line carrying its `path`.
    const emit = (raw: string): void => {
      if (accepts(raw))
        process.stdout.write(`${input.json === true ? JSON.stringify({ path: logPath, line: raw }) : render(raw)}\n`)
    }
    // A chunk can end mid-line, so only complete lines are printed and the tail carried over.
    let partial = ''
    await followLog(logPath, lines, (chunk) => {
      partial += chunk
      const parts = partial.split('\n')
      partial = parts.pop() ?? ''
      for (const part of parts) {
        // A stored row is never blank; `--json` keeps every line as it is on disk.
        if (part.length > 0 || input.json === true || !isServerLog)
          emit(part)
      }
    }, undefined, opening)
    if (partial.length > 0)
      emit(partial)
    return
  }

  const { lines: output, matched } = filtered ? readMatching() : { lines: readLog(logPath, lines), matched: null }

  // Checked before either output form so `--json` and text agree on an unreadable log.
  if (output.length === 0 && isUnreadable(logPath)) {
    if (input.json === true) {
      printJson({ path: logPath, error: 'unreadable' })
    }
    else {
      // stderr: stdout is the answer.
      refusal(`cannot read ${logPath} — check its permissions`)
    }
    process.exitCode = 1
    return
  }

  if (input.json === true) {
    printJson({ path: logPath, lines: output, ...(matched === null ? {} : { matched }) })
    return
  }

  if (output.length === 0) {
    process.stdout.write(`${dim(`${matched === null ? 'no output yet' : 'no line matches'} — ${logPath}`)}\n`)
    return
  }

  const cut = matched !== null && matched > output.length ? dim(` (the last ${output.length} of ${matched} matching lines)`) : ''
  process.stdout.write(`${bold(logPath)}${cut}\n`)
  for (const line of output)
    process.stdout.write(`${render(line)}\n`)
}

/** One stored JSONL line; one that does not parse is its raw text, not dropped. */
function readRow(raw: string, server: boolean): LogRow {
  if (!server)
    return { text: raw }
  try {
    const parsed = JSON.parse(raw) as { text?: unknown, stream?: unknown, ts?: unknown } | null
    if (typeof parsed?.text === 'string') {
      return {
        text: parsed.text,
        ...(typeof parsed.stream === 'string' ? { stream: parsed.stream } : {}),
        ...(typeof parsed.ts === 'number' ? { ts: parsed.ts } : {}),
      }
    }
  }
  catch {
  }
  return { text: raw }
}

export const logsCommand = defineCommand({
  // No `description`: the one copy is `SUMMARIES` in `cli.ts`.
  meta: { name: 'logs' },
  args: logsArgs,
  async run({ args }) {
    try {
      await runLogs({ id: args.id, all: args.all, files: args.files, file: args.file, out: args.out, clear: args.clear, persisted: args.persisted, yes: args.yes, lines: args.lines, search: args.search, stream: args.stream, since: args.since, timestamps: args.timestamps, follow: args.follow, json: args.json, workspace: args.workspace })
    }
    catch (error) {
      fail(errorMessage(error))
    }
  },
})
