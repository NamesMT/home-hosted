import type { ServerUsage, UsagePoint } from '#src/shared/contracts'
import process from 'node:process'
import { stripVTControlCharacters } from 'node:util'
import { defineCommand } from 'citty'
import { bold, dim, fail, invocation, paint, printJson } from '#src/cli/io'
import { parseSince } from '#src/cli/log-filter'
import { readRef } from '#src/cli/server-ref'
import { errorMessage } from '#src/shared/error-message'
import { formatDateTimeIso } from '#src/shared/ui-format'
import { coarsenUsage, summarizeUsage, USAGE_MAX_HOURS } from '#src/shared/usage-history'

/**
 * `usage` — each server's live CPU and memory, over the local `/_hh` channel; with an id, that
 * server's recorded history. An entry with no sample prints a dash, never `0`.
 */

export const usageArgs = {
  id: { type: 'positional', required: false, description: 'a server, for its recorded history' },
  since: { type: 'string', description: 'with an id: how far back (30m, 24h, 7d or an ISO date; default 24h)' },
  workspace: { type: 'string', alias: 'w', description: 'with an id: the workspace the server is in' },
  json: { type: 'boolean', description: 'print machine-readable JSON' },
} as const

/** Rows of the history table and columns of its sparklines. */
const HISTORY_ROWS = 24
const SPARK_WIDTH = 48
const SPARK_STEPS = '▁▂▃▄▅▆▇█'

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
export function usageLines(rows: string[][], headers = ['SERVER', 'STATUS', 'CPU', 'MEMORY', 'PROCS', 'STARTS', 'CRASH', 'UP']): string[] {
  const seen = (text: string): number => stripVTControlCharacters(text).length
  const widths = headers.map((header, index) => Math.max(header.length, ...rows.map(row => seen(row[index] ?? ''))))
  const line = (columns: string[]): string =>
    columns.map((column, index) => column + ' '.repeat(widths[index]! - seen(column))).join('  ').trimEnd()
  return [bold(line(headers)), ...rows.map(line)]
}

/**
 * One character per slot of `[from, to]`, scaled from zero to the largest value; `·` is a slot with no
 * reading, so a gap shows as one.
 */
export function sparkline(points: UsagePoint[], window: { from: number, to: number, bucketMs: number }, value: (point: UsagePoint) => number | undefined): string {
  const { from, to, bucketMs } = window
  const slots = Math.min(SPARK_WIDTH, Math.max(1, Math.ceil((to - from) / bucketMs)))
  const sums = Array.from({ length: slots }, () => ({ total: 0, count: 0 }))
  for (const point of points) {
    const reading = value(point)
    if (reading === undefined)
      continue
    const slot = sums[Math.min(slots - 1, Math.max(0, Math.floor((point.at + bucketMs / 2 - from) / (to - from) * slots)))]!
    slot.total += reading
    slot.count += 1
  }
  const top = Math.max(...sums.filter(slot => slot.count > 0).map(slot => slot.total / slot.count), 0)
  return sums
    .map(({ total, count }) => count === 0 ? '·' : SPARK_STEPS[top === 0 ? 0 : Math.round(total / count / top * (SPARK_STEPS.length - 1))])
    .join('')
}

const percent = (value: number): string => `${value.toFixed(1)}%`
const minute = (at: number): string => formatDateTimeIso(at).slice(0, 16)

/** The history of one server, as `usage <id>` prints it. Exported for its test. */
export function historyLines(label: string, usage: ServerUsage): string[] {
  const { points, events, from, to, bucketMs } = usage
  const head = `${bold(label)}  ${dim(`${minute(from)} → ${minute(to)}`)}`
  if (points.length === 0 && events.length === 0)
    return [head, dim('no history yet — the panel records a reading every few seconds while the server runs')]

  const summary = summarizeUsage(points)
  const lines = [head]
  if (summary.cpu !== null)
    lines.push(`CPU     ${sparkline(points, usage, point => point.cpuAvg)}  avg ${percent(summary.cpu.avg)}  peak ${percent(summary.cpu.max)}`)
  if (summary.rss !== null)
    lines.push(`MEMORY  ${sparkline(points, usage, point => point.rssMax)}  min ${formatBytes(summary.rss.min)}  peak ${formatBytes(summary.rss.max)}`)

  const table = coarsenUsage(points, bucketMs, HISTORY_ROWS)
  // A row per span that has a reading or an event: a crash with nothing sampled still has its line.
  const spanOf = (at: number): number => Math.floor(at / table.widthMs) * table.widthMs
  const starts = [...new Set([...table.points.map(point => point.at), ...events.map(event => spanOf(event.ts))])].sort((a, b) => a - b)
  const byStart = new Map(table.points.map(point => [point.at, point]))
  const rows = starts.map((start) => {
    const point = byStart.get(start)
    return [
      minute(start),
      cell(point?.cpuAvg, percent),
      cell(point?.cpuMax, percent),
      cell(point?.rssMax, formatBytes),
      eventsText(events.filter(event => spanOf(event.ts) === start)),
    ]
  })
  return [...lines, '', ...usageLines(rows, ['TIME', 'CPU AVG', 'CPU PEAK', 'MEMORY PEAK', 'EVENTS'])]
}

/** `start ×3, crash`, the crash in red. */
function eventsText(events: ServerUsage['events']): string {
  const counts = new Map<string, number>()
  for (const { type } of events) counts.set(type, (counts.get(type) ?? 0) + 1)
  return [...counts]
    .map(([type, count]) => `${type === 'crash' ? paint('31', type) : type}${count > 1 ? ` ×${count}` : ''}`)
    .join(', ')
}

/** The window `--since` asks for, as the route's whole hours and the instant to cut at. */
export function sinceWindow(raw: string | undefined, now: number): { hours: number, since: number } | { error: string } {
  const parsed = parseSince(raw ?? '24h', now)
  if ('error' in parsed)
    return parsed
  const hours = Math.ceil((now - parsed.since) / 3_600_000)
  if (hours < 1)
    return { error: `--since must be in the past — got "${raw}"` }
  if (hours > USAGE_MAX_HOURS)
    return { error: `--since reaches back 7 days at most, which is what the panel keeps — got "${raw}"` }
  return { hours, since: parsed.since }
}

async function runHistory(input: { id: string, since?: string, workspace?: string, json?: boolean }): Promise<void> {
  const { id, workspace } = readRef(input.id, input.workspace)
  const window = sinceWindow(input.since, Date.now())
  if ('error' in window)
    fail(window.error)

  const { answeredAbout, panelApi } = await import('#src/cli/panel-api')
  const answer = await panelApi('GET', `/api/servers/${encodeURIComponent(id)}/usage`, { query: { workspace, hours: String(window.hours) }, timeoutMs: 30_000 })
  if (answer === null)
    fail(`home-hosted is not running — the history is the panel's, so start it with \`${invocation()} up\``)
  if (answer.status === 404 && answer.body.code === 'NOT_FOUND')
    fail(`the panel predates usage history — \`${invocation()} restart\` it on this release`)
  const body = await answeredAbout(answer, { kind: 'server', id, command: 'usage' }) as unknown as ServerUsage

  // The route answers whole hours; `--since` may ask for less.
  const usage: ServerUsage = {
    ...body,
    from: Math.max(body.from, window.since),
    points: body.points.filter(point => point.at + body.bucketMs > window.since),
    events: body.events.filter(event => event.ts >= window.since),
  }
  if (input.json === true) {
    printJson({ id, ...(workspace === undefined ? {} : { workspaceId: workspace }), ...usage })
    return
  }
  for (const line of historyLines(workspace === undefined ? id : `${workspace}/${id}`, usage))
    process.stdout.write(`${line}\n`)
}

export async function runUsage(input: { id?: string, since?: string, workspace?: string, json?: boolean }): Promise<void> {
  if (input.id !== undefined && input.id.length > 0)
    return runHistory({ ...input, id: input.id })
  const refused = input.since !== undefined ? '--since' : input.workspace !== undefined ? '--workspace' : null
  if (refused !== null)
    fail(`${refused} needs a server id — \`${invocation()} usage <id> ${refused} …\``)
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
      await runUsage({ id: args.id, since: args.since, workspace: args.workspace, json: args.json })
    }
    catch (error) {
      fail(errorMessage(error))
    }
  },
})
