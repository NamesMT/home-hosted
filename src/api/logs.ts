import type { AppDeps } from '#src/app'
import type { LogCursor, LogLine } from '#src/shared/contracts'
import fs, { createReadStream } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { unknownServerError } from '#src/helpers/action-result'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { limitAllows, mayReadJobLogs, mayReadLog, requireWorkspace, workspaceLimit, workspaceOf, workspaceQuerySchema } from '#src/helpers/workspace'
import { searchLogs } from '#src/services/log-search'
import { logHistoryViewSchema, logPageQuerySchema, logSearchQuerySchema, logSearchViewSchema, logServersViewSchema, okResponseSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'

/** The tail window's top, and the default. The floor lives in `logPageQuerySchema`. */
const MAX_TAIL = 5000
const DEFAULT_TAIL = 500

const idParam = lazy(() => type({ id: 'string >= 1' }))
// The workspace schema is the `merge` argument, which keeps the result strict.
const downloadQuery = lazy(() => type({ 'file?': 'string' }).merge(workspaceQuerySchema))
const historyQuery = lazy(() => logPageQuerySchema.merge(workspaceQuerySchema))

interface PositionedLine {
  line: LogLine
  position: { ts: number, n: number }
}

/** Numbers each line within its millisecond and stamps the `<ts>:<n>` cursor a client passes back. */
function withCursors(lines: LogLine[]): PositionedLine[] {
  let lastTs = Number.NaN
  let n = 0
  return lines.map((line) => {
    n = line.ts === lastTs ? n + 1 : 0
    lastTs = line.ts
    return { line: { ...line, cursor: `${line.ts}:${n}` }, position: { ts: line.ts, n } }
  })
}

/**
 * Orders a cursor against a line's position. A bare millisecond equals every line in it, which keeps
 * the older `?since=<ts>` meaning.
 */
function compareCursor(cursor: LogCursor, position: { ts: number, n: number | null }): number {
  if (cursor.ts !== position.ts)
    return cursor.ts - position.ts
  if (cursor.n === null || position.n === null)
    return 0
  return cursor.n - position.n
}

/**
 * One page of a log: filters, the `after`/`before` cursors and the tail, over a tail reader. Shared by
 * a server's log and a job's, so both page the same way. `further` names where older lines are.
 */
export async function pageLogLines(
  readTail: (lines: number) => Promise<LogLine[]>,
  query: { tail?: number, search?: string, stream?: string, after?: LogCursor, since?: LogCursor, before?: LogCursor },
  further: string,
): Promise<{ searched: number | null, lines: LogLine[] }> {
  const tail = query.tail ?? DEFAULT_TAIL
  const search = query.search?.trim() ?? ''
  const stream = query.stream ?? ''
  if (query.after !== undefined && query.since !== undefined)
    throw new DetailedError('`since` is the older name for `after` — send one of them', { statusCode: 400, code: 'INVALID_INPUT' })
  const after = query.after ?? query.since
  const before = query.before
  if (after !== undefined && before !== undefined && compareCursor(after, before) >= 0) {
    throw new DetailedError('`after` must be an earlier cursor than `before` — they select opposite halves of one window', {
      statusCode: 400,
      code: 'INVALID_INPUT',
    })
  }

  // A filter reads a wider window than the display tail, or "the last 500 stderr lines" would mean
  // the stderr lines among the last 500; a cursor may name any line in the readable history.
  const window = after !== undefined || before !== undefined || search.length > 0 || stream.length > 0 ? Math.max(tail, MAX_TAIL) : tail
  // Positions come from the unfiltered window, so a line's cursor does not depend on the filter.
  const read = withCursors(await readTail(window))

  // A cursor older than everything read is refused, not answered short: lines on disk were not
  // read, and `[]` would claim nothing was logged. Judged on the unfiltered window — a filter that
  // matches nothing old must not make a reachable cursor look out of range.
  const oldestTs = read[0]?.position.ts
  if (read.length >= window && oldestTs !== undefined) {
    // A window cut mid-millisecond numbers that millisecond from the cut, so a `<ts>:<n>` cursor
    // inside it cannot be trusted either.
    const tooOld = (cursor: LogCursor, inclusive: boolean): boolean =>
      cursor.ts < oldestTs || (cursor.ts === oldestTs && (inclusive || cursor.n !== null))
    if ((after !== undefined && tooOld(after, false)) || (before !== undefined && tooOld(before, true))) {
      throw new DetailedError(`the cursor is older than the ${window} lines this route reads — read further back with \`${further}\`, or read the log file on disk`, {
        statusCode: 400,
        code: 'CURSOR_OUT_OF_RANGE',
      })
    }
  }

  let lines = stream.length > 0 ? read.filter(line => line.line.stream === stream) : read
  // What the search actually looked at (the UI prints it), which a short log makes smaller.
  const searched = search.length > 0 ? lines.length : null
  if (search.length > 0) {
    const needle = search.toLowerCase()
    lines = lines.filter(line => line.line.text.toLowerCase().includes(needle))
  }

  // Exclusive cursors. Each keeps at most `tail` lines in its paging direction (`after` oldest
  // first, `before` newest); a full page means "ask again from the new cursor".
  if (after !== undefined)
    lines = lines.filter(line => compareCursor(after, line.position) < 0)
  if (before !== undefined)
    lines = lines.filter(line => compareCursor(before, line.position) > 0)
  const page = after !== undefined && before === undefined ? lines.slice(0, tail) : lines.slice(-tail)

  return { searched, lines: page.map(entry => entry.line) }
}

export function createLogsRoute(deps: AppDeps) {
  return appFactory.createApp()
    .get(
      '/logs',
      describeRoute({
        tags: ['logs'],
        summary: 'Every server in one workspace with its on-disk log files',
        responses: { 200: { description: 'Log sources', content: jsonBody(logServersViewSchema) } },
      }),
      validate('query', workspaceQuerySchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        return c.json({
          servers: runtime.supervisor.views().filter(server => mayReadLog(c, runtime.id, server.id)).map(server => ({
            serverId: server.id,
            label: server.config.label ?? server.id,
            status: server.status,
            ...runtime.logFiles.info(server.id),
          })),
        })
      },
    )

    .get(
      '/log-search',
      describeRoute({
        tags: ['logs'],
        summary: 'Search every server\'s and job\'s log at once',
        description: `The newest matching lines, oldest first, each with its workspace, kind and id. Without \`workspace\`, every workspace the caller may read. \`search\` ignores case; \`limit\` is 1 to 1000 (100). It reads the last ${MAX_TAIL} lines of each log.`,
        responses: { 200: { description: 'The matches', content: jsonBody(logSearchViewSchema) }, 403: { description: 'A workspace the account may not use (`TOKEN_SCOPE`)' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', logSearchQuerySchema),
      async (c) => {
        const { search, stream, since, limit = 100, workspace } = c.req.valid('query')
        const allowed = workspaceLimit(c)
        // The scope guard leaves this narrowing to the route. An empty `?workspace=` names none.
        if (workspace && !limitAllows(allowed, workspace))
          throw new DetailedError(`this account is limited to ${allowed!.join(', ')} — it cannot act on "${workspace}"`, { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: allowed } })
        const runtimes = workspace ? [requireWorkspace(id => deps.panel.requireWorkspace(id), workspace)] : deps.panel.workspaces()
        const searched = runtimes.filter(runtime => limitAllows(allowed, runtime.id))
        const sources = searched.flatMap(runtime => [
          ...runtime.store.servers.filter(({ id }) => mayReadLog(c, runtime.id, id)).map(({ id }) => ({ workspaceId: runtime.id, kind: 'server' as const, id, read: (lines: number) => runtime.logFiles.readTail(id, lines) })),
          ...(mayReadJobLogs(c) ? runtime.jobs.list() : []).map(({ id }) => ({ workspaceId: runtime.id, kind: 'job' as const, id, read: (lines: number) => runtime.jobs.readLog(id, lines) })),
        ])
        const filter = { ...(search === undefined ? {} : { search: search.trim().toLowerCase() }), ...(stream === undefined ? {} : { stream }), ...(since === undefined ? {} : { since }) }
        for (const runtime of searched)
          runtime.logFiles.flush()
        const found = await searchLogs(sources, filter, { limit, depth: MAX_TAIL })
        return c.json({ ...found, notKept: searched.filter(runtime => !runtime.logFiles.config.persist).map(runtime => runtime.id) })
      },
    )

    .get(
      '/logs/:id',
      describeRoute({
        tags: ['logs'],
        summary: 'Persisted log lines, with search, a stream filter and cursors',
        description: '`tail` is 50 to 5000; `stream` is `stdout`, `stderr` or `system`. A cursor older than the lines it can read is `400 CURSOR_OUT_OF_RANGE`. Each line carries a `cursor`; pass it back as `?after=` (oldest first) or `?before=` (newest last) to page without repeating or skipping a line: both are exclusive, a cursor is `<ts>:<n>` (the `n`th line of millisecond `ts`), and a bare `<ts>` stands for that whole millisecond. These are log positions, not the `?since=<seq>` of the event streams; `?since=` here is the older name for `?after=`.',
        responses: { 200: { description: 'Lines', content: jsonBody(logHistoryViewSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', historyQuery),
      validate('param', idParam),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownServerError(id)

        const { searched, lines } = await pageLogLines(n => runtime.logFiles.readTail(id, n), c.req.valid('query'), `GET /api/logs/${id}/download`)
        const info = runtime.logFiles.info(id)
        return c.json({
          serverId: id,
          enabled: info.enabled,
          sizeBytes: info.sizeBytes,
          files: info.files.map(file => file.name),
          searched,
          lines,
        })
      },
    )

    /** Raw file download; the name is checked against the rotation allowlist. */
    .get(
      '/logs/:id/download',
      describeRoute({
        tags: ['logs'],
        summary: 'Download one rotated log file',
        description: '`file` names one rotation (`404 UNKNOWN_LOG_FILE` otherwise).',
        responses: { 200: { description: 'the log file, one JSON line per entry', content: { 'application/x-ndjson': {} } }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', downloadQuery),
      validate('param', idParam),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownServerError(id)

        const requested = c.req.valid('query').file ?? `${id}.log`
        const known = runtime.logFiles.info(id).files.map(file => file.name)
        if (!known.includes(requested))
          throw new DetailedError('unknown log file', { statusCode: 404, code: 'UNKNOWN_LOG_FILE' })

        const file = path.join(runtime.logFiles.directory, requested)
        // Streamed, not read into memory: a rotation may be up to 100 MB.
        const stats = await fs.promises.stat(file)
        return c.body(Readable.toWeb(createReadStream(file)) as ReadableStream, 200, {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Content-Length': String(stats.size),
          'Content-Disposition': `attachment; filename="${requested}"`,
        })
      },
    )

    .delete(
      '/logs/:id',
      describeRoute({
        tags: ['logs'],
        summary: 'Delete the persisted logs of one server',
        responses: { 200: { description: 'Cleared', content: jsonBody(okResponseSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownServerError(id)
        runtime.logFiles.clear(id)
        return c.json({ ok: true })
      },
    )
}
