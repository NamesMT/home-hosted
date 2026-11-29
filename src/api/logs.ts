import type { AppDeps } from '#src/app'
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
import { requireWorkspace, workspaceQuerySchema } from '#src/helpers/workspace'
import { logHistoryQuerySchema, logLinesResponseSchema, logServersViewSchema, okResponseSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'

/** The tail window's top, and the default. The floor lives in `logHistoryQuerySchema`. */
const MAX_TAIL = 5000
const DEFAULT_TAIL = 500

const idParam = lazy(() => type({ id: 'string >= 1' }))
// The workspace schema is the `merge` argument, which keeps the result strict.
const downloadQuery = lazy(() => type({ 'file?': 'string' }).merge(workspaceQuerySchema))
const historyQuery = lazy(() => logHistoryQuerySchema.merge(workspaceQuerySchema))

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
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        return c.json({
          servers: runtime.supervisor.views().map(server => ({
            serverId: server.id,
            label: server.config.label ?? server.id,
            status: server.status,
            ...runtime.logFiles.info(server.id),
          })),
        })
      },
    )

    .get(
      '/logs/:id',
      describeRoute({
        tags: ['logs'],
        summary: 'Persisted log lines, with search and a stream filter',
        responses: { 200: { description: 'Lines', content: jsonBody(logLinesResponseSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', historyQuery),
      validate('param', idParam),
      async (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownServerError(id)

        const query = c.req.valid('query')
        const tail = query.tail ?? DEFAULT_TAIL

        const info = runtime.logFiles.info(id)
        const search = query.search?.trim() ?? ''
        const stream = query.stream ?? ''

        // `since`/`before` are cursors: they select which lines, within a window bounded like `tail`.
        const since = query.since
        const before = query.before
        if (since !== undefined && before !== undefined && since >= before) {
          throw new DetailedError('`since` must be an earlier cursor than `before` — they select opposite halves of one window', {
            statusCode: 400,
            code: 'INVALID_INPUT',
          })
        }

        // A filter reads a wider window than the display tail, or "the last 500 stderr lines" would mean
        // the stderr lines among the last 500.
        const filterWindow = search.length > 0 || stream.length > 0 ? Math.max(tail, MAX_TAIL) : tail
        // A cursor may name any line in the readable history, so it reads the widest window.
        const window = since !== undefined || before !== undefined ? MAX_TAIL : filterWindow

        let lines = await runtime.logFiles.readTail(id, window)
        if (stream.length > 0)
          lines = lines.filter(line => line.stream === stream)

        // What the search actually looked at (the UI prints it), which a short log makes smaller.
        const windowLines = lines.length

        if (search.length > 0) {
          const needle = search.toLowerCase()
          lines = lines.filter(line => line.text.toLowerCase().includes(needle))
        }

        // A cursor older than everything read is refused, not answered short: lines on disk were not
        // read, and `[]` would claim nothing was logged.
        const windowFull = windowLines >= window
        const oldest = lines[0]?.ts
        if (windowFull && (since !== undefined || before !== undefined)) {
          const belowWindow = since !== undefined
            ? since < (oldest ?? Infinity)
            : before !== undefined && before <= (oldest ?? Infinity)
          if (belowWindow) {
            throw new DetailedError(`the cursor is older than the ${window} lines this route reads — read further back with \`GET /api/logs/${id}/download\`, or read the log file on disk`, {
              statusCode: 400,
              code: 'CURSOR_OUT_OF_RANGE',
            })
          }
        }

        // Exclusive cursors. Each keeps at most `tail` lines in its paging direction (`since` oldest
        // first, `before` newest); a full page means "ask again from the new cursor".
        if (since !== undefined) {
          lines = lines.filter(line => line.ts > since)
          return c.json({
            serverId: id,
            enabled: info.enabled,
            sizeBytes: info.sizeBytes,
            files: info.files.map(file => file.name),
            searched: search.length > 0 ? windowLines : null,
            lines: lines.slice(0, tail),
          })
        }
        if (before !== undefined) {
          lines = lines.filter(line => line.ts < before)
          return c.json({
            serverId: id,
            enabled: info.enabled,
            sizeBytes: info.sizeBytes,
            files: info.files.map(file => file.name),
            searched: search.length > 0 ? windowLines : null,
            lines: lines.slice(-tail),
          })
        }

        return c.json({
          serverId: id,
          enabled: info.enabled,
          sizeBytes: info.sizeBytes,
          files: info.files.map(file => file.name),
          searched: search.length > 0 ? windowLines : null,
          lines: lines.slice(-tail),
        })
      },
    )

    /** Raw file download; the name is checked against the rotation allowlist. */
    .get(
      '/logs/:id/download',
      describeRoute({
        tags: ['logs'],
        summary: 'Download one rotated log file',
        responses: { 200: { description: 'the log file, one JSON line per entry', content: { 'application/x-ndjson': {} } }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', downloadQuery),
      validate('param', idParam),
      async (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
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
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownServerError(id)
        runtime.logFiles.clear(id)
        return c.json({ ok: true })
      },
    )
}
