import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { AuthIdentity } from '#src/services/auth'
import type { WorkspaceRuntime } from '#src/services/panel'
import type { SettingsPatch } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import { DetailedError } from '@namesmt/utils'
import { describeRoute } from 'hono-openapi'
import { requireSession } from '#src/api/session-required'
import { invocation } from '#src/cli/io'
import { mergeGroup } from '#src/config/patch'
import { ConfigError } from '#src/config/store'
import { displayHost } from '#src/helpers/bind'
import { afterResponse } from '#src/helpers/deferred'
import { configFailure } from '#src/helpers/error'
import { appFactory } from '#src/helpers/factory'
import { logger } from '#src/helpers/logger'
import { ERROR_RESPONSES, jsonBody, multipartFileBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { workspaceLimit, workspaceOf, workspaceQuerySchema } from '#src/helpers/workspace'
import { createBodyCeiling } from '#src/middleware/body-limit'
import { offsiteProblem } from '#src/services/backups/offsite'
import { checkExposure, checkProxyExposure } from '#src/services/exposure'
import { buildControlView, narrowBackupsFor } from '#src/services/state'
import { unknownBackupIds } from '#src/shared/backup-scope'
import {
  backupOffsiteSchema,
  backupPasswordSchema,
  okResponseSchema,
  settingsPatchSchema,
  settingsSavedSchema,
  settingsViewSchema,
  uiInstallResponseSchema,
  workspaceSettingsPatchSchema,
  workspaceSettingsSavedSchema,
  workspaceSettingsViewSchema,
} from '#src/shared/contracts'

/** Uploads are buffered in memory by `parseBody`, so they get a hard ceiling. */
const MAX_UI_UPLOAD_BYTES = 128 * 1024 * 1024

/** The archive's name is only a label, so it never reaches the filesystem. */
function sanitizeName(name: string): string {
  const cleaned = name.replace(/\.zip$/i, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned.length > 0 ? cleaned.slice(0, 60) : 'custom-ui'
}

/**
 * `PATCH /api/settings` is open to an account limited to some workspaces, but an archive holds all of
 * them: whoever is refused the archives is refused what protects them or sends them away.
 */
function requireWholePanel(c: Context, what: string): void {
  const identity = (c.get as (key: string) => unknown)('identity') as AuthIdentity | undefined
  const workspaces = identity?.account?.workspaces
  if (workspaces !== undefined) {
    throw new DetailedError(
      `this account is limited to ${workspaces.join(', ')} — ${what} spans every workspace, and a workspace limit cannot narrow it`,
      { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces } },
    )
  }
}

/** What a workspace owns and can change on its own — never the panel-wide settings. */
function buildWorkspaceSettings(runtime: WorkspaceRuntime) {
  return {
    id: runtime.id,
    label: runtime.label,
    settingsPath: runtime.store.settingsPath,
    configPath: runtime.store.path,
    configError: runtime.store.configError,
    defaults: runtime.store.defaults,
    logs: runtime.store.logs,
    notifications: {
      defaults: runtime.notifications.defaults(),
      destinations: runtime.notifications.destinations(),
    },
  }
}

export function createSettingsRoute(deps: AppDeps) {
  const settings = deps.panel.settings

  return appFactory.createApp()
    .get(
      '/settings',
      describeRoute({
        tags: ['panel'],
        summary: 'The panel-wide settings: listener, host vitals, backups and UI',
        responses: { 200: { description: 'The settings', content: jsonBody(settingsViewSchema) } },
      }),
      c => c.json({
        control: buildControlView(settings, deps.auth, deps.controlServer.endpoint, deps.tls),
        host: settings.host,
        backups: narrowBackupsFor(deps.backups.view(), workspaceLimit(c)),
        ui: deps.ui.status(),
      }),
    )

    .patch('/settings', describeRoute({
      tags: ['panel'],
      summary: 'Edit the panel-wide settings: listener, host vitals and backups',
      responses: { 200: { description: 'Saved; the listener may be moving', content: jsonBody(settingsSavedSchema) }, 400: ERROR_RESPONSES[400], 409: ERROR_RESPONSES[409] },
    }), validate('json', settingsPatchSchema), async (c) => {
      const patch: SettingsPatch = c.req.valid('json')
      const current = settings.control

      // Refuse an exposure that is not backed by a password before writing anything.
      const exposure = checkExposure(
        {
          ...current,
          host: patch.control?.host ?? current.host,
          auth: { ...current.auth, enabled: patch.control?.auth?.enabled ?? current.auth.enabled },
        },
        deps.auth.passwordSet,
        deps.auth.usingDefaultPassword,
      )
      if (exposure.blockedReason !== null)
        throw new DetailedError(exposure.blockedReason, { statusCode: 400, code: 'EXPOSURE_BLOCKED' })

      // Turning auth off is also an exposure through a `target: "panel"` proxy route, which the proxy's
      // own guard cannot see.
      const proxyExposure = checkProxyExposure(
        deps.proxy.config,
        patch.control?.auth?.enabled ?? current.auth.enabled,
        deps.auth.passwordSet,
        deps.auth.usingDefaultPassword,
        [deps.controlServer.endpoint.port, current.port],
      )
      if (proxyExposure !== null)
        throw new DetailedError(proxyExposure, { statusCode: 400, code: 'PROXY_EXPOSURE_BLOCKED' })

      // Switching auth off needs a session, like clearing the password or restoring `global:secrets`;
      // turning it on stays open to a token.
      if (patch.control?.auth?.enabled === false)
        requireSession(c, deps, 'switching authentication off', `${invocation()} account disable-auth`)

      // Refuse an unknown scope id while a person is present: at pass time an unknown `only` narrows
      // the archive and an unknown `except` widens it, unwatched.
      const scope = patch.backups?.schedule?.scope
      if (scope !== undefined && scope !== null) {
        const unknown = unknownBackupIds(scope.ids, deps.backups.selection().entries)
        if (unknown.length > 0) {
          throw new DetailedError(
            `the automatic backup scope names ${unknown.map(id => `"${id}"`).join(', ')}, which this panel cannot capture`,
            { statusCode: 400, code: 'INVALID_SETTINGS' },
          )
        }
      }

      if (patch.backups?.schedule?.encrypt !== undefined)
        requireWholePanel(c, 'how automatic backups are encrypted')
      if (patch.backups?.schedule?.encrypt === true && !deps.secrets.backupPasswordSet)
        throw new DetailedError('store a backup password before switching the encryption of automatic backups on', { statusCode: 400, code: 'INVALID_SETTINGS' })

      // The off-site command runs as the panel and is handed every workspace's data.
      const offsite = patch.backups?.offsite
      if (offsite !== undefined) {
        requireWholePanel(c, 'the off-site backup copy')
        const next = backupOffsiteSchema.assert(mergeGroup(settings.backups.offsite ?? {}, offsite))
        const problem = next.enabled ? offsiteProblem(next) : null
        if (problem !== null)
          throw new DetailedError(problem, { statusCode: 400, code: 'INVALID_SETTINGS' })
      }

      const previous = { trustProxy: current.auth.trustProxy, tlsEnabled: current.tls.enabled }
      try {
        if (patch.host !== undefined || patch.backups !== undefined || patch.control !== undefined)
          settings.updateGroups(patch)
      }
      catch (error) {
        if (error instanceof ConfigError)
          throw configFailure(error, 'INVALID_SETTINGS')
        throw error
      }

      // Who may use the panel can change with `auth` (on/off, session lifetime): open streams re-ask.
      if (patch.control?.auth !== undefined)
        deps.auth.notifyCredentialsChanged()

      const next = settings.control
      const endpointChanged = next.host !== deps.controlServer.endpoint.host || next.port !== deps.controlServer.endpoint.port
      const proxyChanged = next.auth.trustProxy !== previous.trustProxy
      const tlsChanged = next.tls.enabled !== previous.tlsEnabled
      let targetUrl: string | null = null

      if (endpointChanged || proxyChanged || tlsChanged) {
      // Moving the listener kills the connection serving this response, so it happens afterwards; a
      // failure reverts the config and shows as `restartRequired`.
        const nextProtocol = tlsChanged ? (next.tls.enabled ? 'https' : 'http') : deps.controlServer.endpoint.protocol
        targetUrl = `${nextProtocol}://${displayHost(next.host)}:${next.port}`

        afterResponse(async () => {
          const result = endpointChanged
            ? await deps.controlServer.rebind({ host: next.host, port: next.port })
            : await deps.controlServer.restart()

          if (result.ok) {
            logger.info(`control panel listening on ${deps.controlServer.endpoint.url}`)
            return
          }

          logger.error(`could not move the control panel: ${result.error ?? 'unknown error'}`)
          settings.updateControl({
            host: deps.controlServer.endpoint.host,
            port: deps.controlServer.endpoint.port,
            ...(proxyChanged ? { auth: { trustProxy: previous.trustProxy } } : {}),
            ...(tlsChanged ? { tls: { enabled: previous.tlsEnabled } } : {}),
          })
        }, error => logger.error('control panel move failed', error))
      }

      return c.json({
      // `control` is the listener live now; `targetUrl` is where it is about to be.
        control: buildControlView(settings, deps.auth, deps.controlServer.endpoint, deps.tls),
        host: settings.host,
        backups: narrowBackupsFor(deps.backups.view(), workspaceLimit(c)),
        ui: deps.ui.status(),
        rebinding: endpointChanged || proxyChanged || tlsChanged,
        targetUrl,
      })
    })

    .put('/settings/backup-password', describeRoute({
      tags: ['backups'],
      summary: 'Store the password automatic backups are encrypted with (write-only)',
      responses: { 200: { description: 'Stored', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400] },
    }), validate('json', backupPasswordSchema), (c) => {
      deps.secrets.setBackupPassword(c.req.valid('json').password)
      return c.json({ ok: true })
    })

    /** Refused while in use: every later automatic backup would fail. */
    .delete('/settings/backup-password', describeRoute({
      tags: ['backups'],
      summary: 'Forget the password automatic backups are encrypted with',
      responses: { 200: { description: 'Removed', content: jsonBody(okResponseSchema) }, 409: ERROR_RESPONSES[409] },
    }), (c) => {
      if (settings.backups.schedule.encrypt === true)
        throw new DetailedError('automatic backups are encrypted with this password — switch their encryption off first', { statusCode: 409, code: 'BACKUP_PASSWORD_IN_USE' })
      deps.secrets.setBackupPassword(null)
      return c.json({ ok: true })
    })

  /**
   * Replace the panel's UI with an uploaded static build, validated and staged before the swap.
   */
    .post('/settings/ui', describeRoute({
      tags: ['panel'],
      summary: 'Replace the panel UI with an uploaded static build',
      // `multipart/form-data` with one part, `file`: a zip of the built UI.
      requestBody: {
        required: true,
        content: { 'multipart/form-data': { schema: multipartFileBody } },
      },
      responses: { 200: { description: 'Installed', content: jsonBody(uiInstallResponseSchema) }, 400: ERROR_RESPONSES[400], 403: { description: 'An API token may not install a UI' }, 413: ERROR_RESPONSES[413] },
    }),
    // A UI is script on the panel's own origin, so installing one needs a session, checked before the upload is read.
    async (c, next) => {
      requireSession(c, deps, 'installing a UI', `${invocation()} ui-switch --file <zip>`)
      await next()
    },
    // Bound the body while it arrives: a chunked upload sends no `Content-Length`.
    createBodyCeiling(MAX_UI_UPLOAD_BYTES), async (c) => {
      const body = await c.req.parseBody()
      const file = body.file
      if (!(file instanceof File))
        throw new DetailedError('expected a `file` field with the UI archive', { statusCode: 400, code: 'MISSING_FILE' })
      if (file.size > MAX_UI_UPLOAD_BYTES)
        throw new DetailedError(`the upload is larger than ${Math.round(MAX_UI_UPLOAD_BYTES / 1024 / 1024)}MB`, { statusCode: 413, code: 'UPLOAD_TOO_LARGE' })

      const staging = path.join(path.dirname(deps.ui.directory), `.ui-upload-${Date.now()}.zip`)
      try {
        await fs.promises.writeFile(staging, Buffer.from(await file.arrayBuffer()))
        const result = await deps.ui.install(staging, sanitizeName(file.name))
        if (!result.ok)
          throw new DetailedError(result.error, { statusCode: 400, code: 'INVALID_UI' })

        logger.info(`UI replaced with ${result.meta.name} (${result.meta.files} files)`)
        return c.json({ ok: true, meta: result.meta, ui: deps.ui.status() })
      }
      finally {
        fs.rmSync(staging, { force: true })
      }
    })

    /** Back to the stock UI. */
    .delete('/settings/ui', describeRoute({
      tags: ['panel'],
      summary: 'Go back to the stock UI',
      responses: { 200: { description: 'Reverted', content: jsonBody(uiInstallResponseSchema) } },
    }), (c) => {
      const removed = deps.ui.revert()
      logger.info(removed ? 'custom UI removed — the stock panel is back' : 'no custom UI was installed')
      return c.json({ ok: true, removed, ui: deps.ui.status() })
    })

    .get(
      '/settings/workspace',
      describeRoute({
        tags: ['panel'],
        summary: 'One workspace\'s own settings: server defaults, logs and notifications',
        responses: { 200: { description: 'The workspace settings', content: jsonBody(workspaceSettingsViewSchema) } },
      }),
      validate('query', workspaceQuerySchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        return c.json(buildWorkspaceSettings(runtime))
      },
    )

    .patch(
      '/settings/workspace',
      describeRoute({
        tags: ['panel'],
        summary: 'Edit one workspace\'s server defaults, logs and notifications',
        responses: { 200: { description: 'Saved', content: jsonBody(workspaceSettingsSavedSchema) }, 400: ERROR_RESPONSES[400], 409: ERROR_RESPONSES[409] },
      }),
      validate('query', workspaceQuerySchema),
      validate('json', workspaceSettingsPatchSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const patch = c.req.valid('json')
        try {
          if (patch.defaults !== undefined || patch.logs !== undefined || patch.notifications !== undefined)
            runtime.store.updateSettingsGroups(patch)
          // `keep` bounds the directory now, not at the next rotation.
          if (patch.logs !== undefined)
            runtime.logFiles.prune()
          // A removed destination's bot token goes too, or a later destination reusing the id inherits it.
          if (patch.notifications !== undefined)
            runtime.secrets.forgetTelegramTokens(runtime.store.notifications.destinations.map(destination => destination.id))
        }
        catch (error) {
          if (error instanceof ConfigError)
            throw configFailure(error, 'INVALID_SETTINGS')
          throw error
        }

        return c.json(buildWorkspaceSettings(runtime))
      },
    )
}
