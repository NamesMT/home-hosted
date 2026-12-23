import process from 'node:process'
import { stripVTControlCharacters } from 'node:util'
import { defineCommand } from 'citty'
import { bold, dim, fail, invocation, paint, printJson } from '#src/cli/io'
import { errorMessage } from '#src/shared/error-message'

/**
 * `usage` — each server's live CPU and memory, over the local `/_hh` channel. An entry with no sample
 * prints a dash, never `0`.
 */

export const usageArgs = {
  json: { type: 'boolean', description: 'print machine-readable JSON' },
} as const

interface UsageEntry {
  id: string
  workspaceId: string
  label: string
  status: string
  cpuPercent?: number
  rssBytes?: number
  processes?: number
  /**
   * Starts inside the panel's history window. The wire field `restarts` counts the same thing, but the
   * API's `server.restarts` is the crash budget — a different quantity, hence the rename.
   */
  starts?: number
  restarts?: number
  crashes?: number
  uptimeRatio?: number
}

function formatBytes(bytes: number): string {
  const mb = bytes / 1024 / 1024
  if (mb < 1024)
    return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}

function cell(read: number | undefined, render: (value: number) => string): string {
  return read === undefined ? dim('—') : render(read)
}

/** Either spelling the panel sent; `--json` always reports `starts`. */
function startsOf(entry: UsageEntry): number | undefined {
  return entry.starts ?? entry.restarts
}

function toJson(body: { servers?: UsageEntry[], sampledAt?: number }): Record<string, unknown> {
  const servers = (body.servers ?? []).map((entry) => {
    const count = startsOf(entry)
    const renamed: Record<string, unknown> = { ...entry }
    delete renamed.restarts
    if (count !== undefined)
      renamed.starts = count
    return renamed
  })
  return { ...(body.sampledAt === undefined ? {} : { sampledAt: body.sampledAt }), servers }
}

/** The header and one line per row; the cells may be coloured, so widths count what is seen. */
export function usageLines(rows: string[][]): string[] {
  const headers = ['SERVER', 'STATUS', 'CPU', 'MEMORY', 'PROCS', 'STARTS', 'CRASH', 'UP']
  const seen = (text: string): number => stripVTControlCharacters(text).length
  const widths = headers.map((header, index) => Math.max(header.length, ...rows.map(row => seen(row[index] ?? ''))))
  const line = (columns: string[]): string =>
    columns.map((column, index) => column + ' '.repeat(widths[index]! - seen(column))).join('  ').trimEnd()
  return [bold(line(headers)), ...rows.map(line)]
}

export async function runUsage(input: { json?: boolean }): Promise<void> {
  const { readRuntime, requestControl, runtimeIsAlive, runtimeIsGone, clearRuntime } = await import('#src/helpers/daemon')

  const runtime = readRuntime()
  if (runtime === null || !await runtimeIsAlive(runtime)) {
    if (runtime !== null && await runtimeIsGone(runtime))
      clearRuntime(runtime)
    fail(`home-hosted is not running — start it with \`${invocation()} up\``)
  }

  const answer = await requestControl(runtime, '/_hh/usage', 15_000, 'GET')
  if (answer === null)
    fail(`the control panel is not answering on ${runtime.probeUrl}`)
  if (answer.status !== 200)
    fail(`the panel answered ${answer.status} — it may predate this command; restart it on this release`)

  const body = (answer.body ?? {}) as { servers?: UsageEntry[], sampledAt?: number }
  const servers = body.servers ?? []

  if (input.json === true) {
    printJson(toJson(body))
    return
  }

  if (servers.length === 0) {
    process.stdout.write(`${dim('no servers are configured in this panel')}\n`)
    return
  }

  const ranked = [...servers].sort((a, b) => (b.rssBytes ?? 0) - (a.rssBytes ?? 0))
  const rows = ranked.map(entry => [
    entry.workspaceId === 'default' ? entry.id : `${entry.workspaceId}/${entry.id}`,
    entry.status,
    cell(entry.cpuPercent, value => `${value.toFixed(1)}%`),
    cell(entry.rssBytes, formatBytes),
    cell(entry.processes, value => String(value)),
    // Starts, not just crashes: a flapping entry uses little at any sample and counts no crash until the panel gives up.
    cell(startsOf(entry), value => (value === 0 ? dim('0') : String(value))),
    cell(entry.crashes, value => (value === 0 ? dim('0') : paint('31', String(value)))),
    cell(entry.uptimeRatio, value => `${Math.round(value * 100)}%`),
  ])

  for (const line of usageLines(rows))
    process.stdout.write(`${line}\n`)

  if (body.sampledAt === undefined)
    process.stdout.write(`${dim('no host sample yet — readings appear once the panel has sampled')}\n`)
}

export const usageCommand = defineCommand({
  meta: { name: 'usage' },
  args: usageArgs,
  async run({ args }) {
    try {
      await runUsage({ json: args.json })
    }
    catch (error) {
      fail(errorMessage(error))
    }
  },
})
