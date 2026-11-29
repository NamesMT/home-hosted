import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, dim, fail, refusal } from '#src/cli/io'
import { errorMessage } from '#src/shared/error-message'

/** `logs` answers "what has the panel been saying" — the file `up` redirects it into. */

export const logsArgs = {
  id: { type: 'positional', required: false, description: 'show one server\'s own log instead of the panel console' },
  lines: { type: 'string', description: 'how many lines to show: a count of at least 1 (default 50), or `all`' },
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
async function resolveTarget(input: { id?: string, workspace?: string }): Promise<LogTarget> {
  const { daemonLogPath, workspaceLogsDir, workspacesPath } = await import('#src/helpers/paths')
  if (input.id === undefined || input.id.length === 0)
    return { file: daemonLogPath }

  const id = input.id.trim()
  const explicit = input.workspace !== undefined && input.workspace.length > 0
  if (!explicit) {
    const workspaceId = await defaultWorkspace(workspacesPath)
    return { file: path.join(workspaceLogsDir(workspaceId), `${id}.log`), workspaceId, serverId: id }
  }
  // Refused rather than guessed: a server id is only unique inside a workspace.
  const workspaceId = input.workspace!.trim()
  return { file: path.join(workspaceLogsDir(workspaceId), `${id}.log`), workspaceId, serverId: id }
}

async function defaultWorkspace(registryFile: string): Promise<string> {
  const { readDefaultWorkspaceId } = await import('#src/config/workspaces')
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
    const { readWorkspaceIds } = await import('#src/config/workspaces')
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
  // Names the config file, not `usage`, which needs an answering panel.
  const hint = suggestion === null
    ? `it is not in ${workspaceServersPath(workspaceId)}`
    : `did you mean \`${suggestion}\`? (${workspaceServersPath(workspaceId)})`
  // `{ lines: [] }` would be the empty success this refusal exists to stop.
  refusal(`unknown server "${serverId}" in workspace "${workspaceId}" — ${hint}`)
  process.exitCode = 1
  return true
}

export async function runLogs(input: { id?: string, lines?: string, follow?: boolean, json?: boolean, workspace?: string }): Promise<void> {
  const { readLog } = await import('#src/helpers/daemon-log')
  const count = parseLines(input.lines)
  if ('error' in count) {
    refusal(count.error)
    process.exitCode = 1
    return
  }
  const lines = count.lines
  const target = await resolveTarget({ id: input.id, workspace: input.workspace })
  const logPath = target.file
  // `--json` hands back the stored record; only the human form is rendered.
  const isServerLog = target.serverId !== undefined

  if (await refuseUnknownServer(target, input.json === true))
    return

  if (input.follow === true) {
    const { followLog } = await import('#src/helpers/daemon-log')
    if (input.json !== true) {
      // A chunk can end mid-line, so only complete lines are rendered and the tail carried over.
      if (!isServerLog) {
        await followLog(logPath, lines, chunk => process.stdout.write(chunk))
        return
      }
      let partial = ''
      const emitLine = (raw: string): void => {
        process.stdout.write(`${renderLine(raw, true)}\n`)
      }
      await followLog(logPath, lines, (chunk) => {
        partial += chunk
        const parts = partial.split('\n')
        partial = parts.pop() ?? ''
        for (const part of parts) {
          if (part.length > 0)
            emitLine(part)
        }
      })
      if (partial.length > 0)
        emitLine(partial)
      return
    }
    // A stream has no single document: `--follow --json` is NDJSON, each line carrying its `path`.
    const emit = (line: string): void => {
      process.stdout.write(`${JSON.stringify({ path: logPath, line })}\n`)
    }
    let pending = ''
    await followLog(logPath, lines, (chunk) => {
      pending += chunk
      const parts = pending.split('\n')
      pending = parts.pop() ?? ''
      for (const part of parts) emit(part)
    })
    if (pending.length > 0)
      emit(pending)
    return
  }

  const output = readLog(logPath, lines)

  // Checked before either output form so `--json` and text agree on an unreadable log.
  if (output.length === 0 && isUnreadable(logPath)) {
    if (input.json === true) {
      process.stdout.write(`${JSON.stringify({ path: logPath, error: 'unreadable' }, null, 2)}\n`)
    }
    else {
      // stderr: stdout is the answer.
      refusal(`cannot read ${logPath} — check its permissions`)
    }
    process.exitCode = 1
    return
  }

  if (input.json === true) {
    process.stdout.write(`${JSON.stringify({ path: logPath, lines: output }, null, 2)}\n`)
    return
  }

  if (output.length === 0) {
    process.stdout.write(`${dim(`no output yet — ${logPath}`)}\n`)
    return
  }

  process.stdout.write(`${bold(logPath)}\n`)
  for (const line of output)
    process.stdout.write(`${renderLine(line, isServerLog)}\n`)
}

/** One stored JSONL line as text; a line that does not parse is shown raw, not dropped. */
function renderLine(raw: string, server: boolean): string {
  if (!server)
    return raw
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null && typeof (parsed as { text?: unknown }).text === 'string')
      return (parsed as { text: string }).text
  }
  catch {
  }
  return raw
}

export const logsCommand = defineCommand({
  // No `description`: the one copy is `SUMMARIES` in `cli.ts`.
  meta: { name: 'logs' },
  args: logsArgs,
  async run({ args }) {
    try {
      await runLogs({ id: args.id, lines: args.lines, follow: args.follow, json: args.json, workspace: args.workspace })
    }
    catch (error) {
      fail(errorMessage(error))
    }
  },
})
