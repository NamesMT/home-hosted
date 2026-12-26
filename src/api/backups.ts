import type { AppDeps } from '#src/app'
import type { BackupCreate, RestoreRequest } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import fs, { createReadStream } from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute, resolver } from 'hono-openapi'
import { createBackup, restoreBackup, storedArchive } from '#src/api/backup-ops'
import { requireOwner } from '#src/api/session-required'
import { invocation } from '#src/cli/io'
import { appFactory } from '#src/helpers/factory'
import { logger } from '#src/helpers/logger'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { ensureStateDir } from '#src/helpers/paths'
import { parseOrThrow } from '#src/helpers/validate'
import { validate } from '#src/helpers/validator'
import { createBodyCeiling } from '#src/middleware/body-limit'
import { backupCreatedResponseSchema, backupCreateSchema, backupFilesResponseSchema, backupSelectionSchema, backupTestRequestSchema, backupTestSchema, okResponseSchema, restorePlanSchema, restoreRequestSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'
import { booleanParam } from '#src/shared/query-params'

/** Uploads are buffered in memory by `parseBody`, so they get a hard ceiling. */
const MAX_UPLOAD_BYTES = 256 * 1024 * 1024

const nameParam = lazy(() => type({ name: 'string >= 1' }))
/** `confirm=true` applies; anything else would silently plan, so a typo is refused instead. */
const restoreQuery = lazy(() => type({ 'confirm?': booleanParam }).onUndeclaredKey('reject'))

export function createBackupsRoute(deps: AppDeps) {
  return appFactory.createApp()
    .get(
      '/backups',
      describeRoute({
        tags: ['backups'],
        summary: 'Archives on disk, and the paths a backup would capture',
        description: 'The selection model of a backup dialog: fetch it when one opens. It is not in the state frame.',
        responses: { 200: { description: 'Backups', content: jsonBody(backupSelectionSchema) } },
      }),
      c => c.json(deps.backups.selection()),
    )

    .post(
      '/backups',
      describeRoute({
        tags: ['backups'],
        summary: 'Create a backup (optionally password-protected)',
        responses: { 201: { description: 'Created', content: jsonBody(backupCreatedResponseSchema) }, 400: ERROR_RESPONSES[400] },
      }),
      validate('json', backupCreateSchema),
      async (c) => {
        const body: BackupCreate = c.req.valid('json')
        return c.json(await createBackup(deps.backups, body), 201)
      },
    )

    .get(
      '/backups/:name/download',
      describeRoute({
        tags: ['backups'],
        summary: 'Download one archive',
        responses: { 200: { description: 'the archive', content: { 'application/zip': {} } }, 404: ERROR_RESPONSES[404] },
      }),
      validate('param', nameParam),
      async (c) => {
        const file = storedArchive(deps.backups, c.req.valid('param').name)

        // Streamed: an archive has no size ceiling. `createReadStream`, not `readableWebStream`, which
        // leaves the handle open when consumed to the end.
        const stats = await fs.promises.stat(file)
        return c.body(Readable.toWeb(createReadStream(file)) as ReadableStream, 200, {
          'Content-Type': 'application/zip',
          'Content-Length': String(stats.size),
          'Content-Disposition': `attachment; filename="${path.basename(file)}"`,
        })
      },
    )

    .delete(
      '/backups/:name',
      describeRoute({
        tags: ['backups'],
        summary: 'Delete one archive',
        responses: { 200: { description: 'Removed', content: jsonBody(backupFilesResponseSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('param', nameParam),
      (c) => {
        if (!deps.backups.remove(c.req.valid('param').name))
          throw new DetailedError('unknown backup', { statusCode: 404, code: 'BACKUP_NOT_FOUND' })
        return c.json({ ok: true, files: deps.backups.list() })
      },
    )

    .post(
      '/backups/:name/copy',
      describeRoute({
        tags: ['backups'],
        summary: 'Send one archive off the machine again, in the background',
        responses: { 202: { description: 'Started; the archive\'s `copy` says how it goes', content: jsonBody(okResponseSchema) }, 404: ERROR_RESPONSES[404], 409: ERROR_RESPONSES[409] },
      }),
      validate('param', nameParam),
      async (c) => {
        const problem = await deps.backups.copyNow(c.req.valid('param').name)
        if (problem !== null)
          throw new DetailedError(problem.message, { statusCode: problem.code === 'BACKUP_NOT_FOUND' ? 404 : 409, code: problem.code })
        return c.json({ ok: true }, 202)
      },
    )

    .post(
      '/backups/:name/test',
      describeRoute({
        tags: ['backups'],
        summary: 'Restore one archive into a temporary folder and say what would not come back',
        description: 'Changes nothing. Answers once the whole archive was read, and needs free space for what it unpacks to. `ok` is false when something in the archive cannot be restored; `missing` lists what this machine has now and the archive does not.',
        responses: { 200: { description: 'What the test found', content: jsonBody(backupTestSchema) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404] },
      }),
      validate('param', nameParam),
      validate('json', backupTestRequestSchema),
      async c => c.json(await deps.backups.test(storedArchive(deps.backups, c.req.valid('param').name), c.req.valid('json').password)),
    )

    /**
     * Restore from a stored backup (`{ "name": "..." }`) or an uploaded one. Without `confirm` it answers
     * with the plan and changes nothing; `password` unlocks a protected archive, and `include`/`exclude`
     * select the items. An upload is `multipart/form-data` with the same fields, so the JSON body is
     * named but not required.
     */
    .post('/backups/restore', describeRoute({
      tags: ['backups'],
      summary: 'Plan or apply a restore from a stored or uploaded archive',
      description: 'Only plans, and changes nothing, unless `?confirm=true`.',
      requestBody: { required: false, content: { 'application/json': { schema: resolver(restoreRequestSchema) } } },
      responses: { 200: { description: 'The plan', content: jsonBody(restorePlanSchema) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404], 413: ERROR_RESPONSES[413] },
    }), validate('query', restoreQuery),
    // Bound the body while it arrives: a chunked upload sends no `Content-Length`.
    createBodyCeiling(MAX_UPLOAD_BYTES), async (c) => {
      const confirm = c.req.valid('query').confirm === true
      const contentType = c.req.header('content-type') ?? ''

      let archive: string
      let uploadedTo: string | null = null
      let request: RestoreRequest

      try {
        if (contentType.includes('multipart/form-data')) {
          const body = await c.req.parseBody()
          const file = body.file
          if (!(file instanceof File))
            throw new DetailedError('expected a `file` field with the archive', { statusCode: 400, code: 'MISSING_FILE' })
          if (file.size > MAX_UPLOAD_BYTES)
            throw new DetailedError(`the upload is larger than ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB`, { statusCode: 413, code: 'UPLOAD_TOO_LARGE' })

          const uploads = path.join(deps.backups.directory, 'uploads')
          ensureStateDir(uploads)
          uploadedTo = path.join(uploads, `upload-${crypto.randomUUID()}.zip`)
          // 0600: the archive may hold declared data in the clear.
          fs.writeFileSync(uploadedTo, Buffer.from(await file.arrayBuffer()), { mode: 0o600 })
          archive = uploadedTo
          // A multipart body only carries strings, so each selection arrives as JSON.
          const jsonField = (key: 'include' | 'exclude' | 'server'): unknown => {
            const raw = typeof body[key] === 'string' && body[key].length > 0 ? body[key] : null
            if (raw === null)
              return undefined
            try {
              return JSON.parse(raw)
            }
            catch {
              throw new DetailedError(key === 'server' ? '`server` must be JSON' : `\`${key}\` must be a JSON array of item ids`, { statusCode: 400, code: key === 'include' ? 'INVALID_INCLUDE' : key === 'exclude' ? 'INVALID_EXCLUDE' : 'INVALID_INPUT' })
            }
          }
          const include = jsonField('include')
          const exclude = jsonField('exclude')
          const server = jsonField('server')
          request = parseOrThrow<RestoreRequest>(restoreRequestSchema, {
            ...(typeof body.password === 'string' ? { password: body.password } : {}),
            ...(include === undefined ? {} : { include }),
            ...(exclude === undefined ? {} : { exclude }),
            ...(server === undefined ? {} : { server }),
          }, 'body')
        }
        else {
          // An empty body is "no name"; a body that is not JSON is a malformed request.
          const text = await c.req.text()
          let raw: unknown = {}
          if (text.trim().length > 0) {
            try {
              raw = JSON.parse(text)
            }
            catch {
              throw new DetailedError('the body is not valid JSON', { statusCode: 400, code: 'INVALID_INPUT' })
            }
          }
          request = parseOrThrow<RestoreRequest>(restoreRequestSchema, raw, 'body')
          if (request.name === undefined)
            throw new DetailedError('expected a backup name or a file upload', { statusCode: 400, code: 'MISSING_ARCHIVE' })
          archive = storedArchive(deps.backups, request.name)
        }

        const plan = await restoreBackup(deps.backups, {
          ...request,
          archive,
          confirm,
          // Restoring `global:secrets` replaces every account, so it is the owner's, like editing one.
          authorizeCredentials: () => requireOwner(c, deps, 'restoring the panel\'s own credentials', `${invocation()} backup restore`),
          authorizeAuthOff: () => {
            if (deps.panel.settings.control.auth.enabled)
              requireOwner(c, deps, 'restoring settings that switch authentication off', `${invocation()} backup restore`)
          },
        })
        // A wrong or missing password is a prompt, not a failure.
        if (plan.needsPassword)
          return c.json(plan)
        if (plan.error !== undefined)
          throw new DetailedError(plan.error, { statusCode: 400, code: 'RESTORE_FAILED', detail: { items: plan.items, applied: plan.applied, skipped: plan.skipped } })
        if (confirm)
          logger.info(`restored from ${path.basename(archive)}: ${plan.applied.join(', ')}`)

        return c.json(plan)
      }
      finally {
        if (uploadedTo !== null)
          fs.rmSync(uploadedTo, { force: true })
      }
    })
}
