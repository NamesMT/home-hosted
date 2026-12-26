import type { HealthConfig, RestartConfig, ServerCreate, ServerDefaults, StopConfig } from '@shared/contracts'
import { diffFields } from '@shared/patch-diff'
import { BOOTSTRAP_TIMEOUT_MS, hookTimeoutMs, ON_DEMAND_IDLE_MINUTES, onDemandPayload } from '@shared/server-form'
import { cloneHealth, SCHEMA_HEALTH, SCHEMA_RESTART, SCHEMA_STOP } from '@/components/settings/settingsForm'
import { commaList, linesToArray, textToEnv } from '@/lib/fields'

/**
 * The add-server dialog's form, as data, so the form → payload mapping is testable on its own.
 * Restart, health, stop and bootstrap start out *equal to the panel defaults* and only travel when
 * the person changed them, so an untouched entry keeps inheriting the defaults instead of freezing
 * today's values.
 */

export interface AddServerForm {
  id: string
  label: string
  command: string
  args: string
  cwd: string
  port: number | null
  bind: string
  autostart: boolean
  persistent: boolean
  enabled: boolean
  onPortConflict: ServerCreate['onPortConflict']
  logBufferLines: number | null
  dependsOn: string
  envFile: string
  env: string
  dataEnvs: string
  backupPaths: string
  backupIgnoreGenerated: boolean
  maxRssMb: number | null
  restart: RestartConfig
  health: HealthConfig
  stop: StopConfig
  bootstrapEnabled: boolean
  bootstrapCommand: string
  bootstrapArgs: string
  bootstrapEnv: string
  /** Seconds: the schema floor is 1000 ms. */
  bootstrapTimeoutSeconds: number | null
  bootstrapRunOnce: boolean
  onDemandEnabled: boolean
  onDemandIdleMinutes: number | null
}

export const ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/

export function blankAddServerForm(defaults?: ServerDefaults): AddServerForm {
  return {
    id: '',
    label: '',
    command: '',
    args: '',
    cwd: '',
    port: null,
    bind: defaults?.bind ?? 'local',
    autostart: defaults?.autostart ?? false,
    persistent: false,
    enabled: defaults?.enabled ?? true,
    onPortConflict: defaults?.onPortConflict ?? 'block',
    logBufferLines: null,
    dependsOn: '',
    envFile: '',
    env: '',
    dataEnvs: '',
    backupPaths: '',
    backupIgnoreGenerated: true,
    maxRssMb: null,
    restart: { ...(defaults?.restart ?? SCHEMA_RESTART) },
    health: cloneHealth(defaults?.health ?? SCHEMA_HEALTH),
    stop: { ...(defaults?.stop ?? SCHEMA_STOP) },
    bootstrapEnabled: false,
    bootstrapCommand: '',
    bootstrapArgs: '',
    bootstrapEnv: '',
    bootstrapTimeoutSeconds: 120,
    bootstrapRunOnce: true,
    onDemandEnabled: false,
    onDemandIdleMinutes: ON_DEMAND_IDLE_MINUTES,
  }
}

/**
 * The catalog keys a validation failure resolves to. Keys, not text: a module-scope `t()` would
 * freeze whichever language was active at import.
 */
export const VALIDATION_KEYS = {
  port: 'validation.port',
  idRequired: 'validation.idRequired',
  idPattern: 'validation.idPattern',
  commandRequired: 'validation.commandRequired',
  bootstrapCommand: 'validation.bootstrapCommand',
} as const

/** A blank, non-nullable numeric field is `NaN` while it is being cleared. */
function finite(value: number | null): number {
  return value !== null && Number.isFinite(value) ? value : 0
}

/**
 * What an entry would inherit if the body said nothing about it: the schema's own
 * defaults, with the panel's `Settings → Server defaults` on top.
 */
function inheritBaseline(defaults?: ServerDefaults): Record<string, unknown> {
  return {
    args: [],
    cwd: '.',
    env: {},
    dataEnvs: {},
    dependsOn: [],
    envFile: '',
    backupPaths: [],
    backupIgnoreGenerated: true,
    resources: { maxRssBytes: 0 },
    bind: defaults?.bind ?? 'local',
    enabled: defaults?.enabled ?? true,
    autostart: defaults?.autostart ?? false,
    persistent: false,
    onPortConflict: defaults?.onPortConflict ?? 'block',
    logBufferLines: defaults?.logBufferLines ?? 500,
  }
}

export function addServerPortError(port: number | null): string | null {
  if (port === null || Number.isNaN(port))
    return null
  return Number.isInteger(port) && port >= 1 && port <= 65535
    ? null
    : VALIDATION_KEYS.port
}

/**
 * The request body: what the person decided, and nothing else. A value equal to what the entry
 * would inherit is left out, so changing `Settings → Server defaults` later still reaches this
 * entry.
 */
export function addServerPayload(form: AddServerForm, defaults?: ServerDefaults): ServerCreate {
  const rssMb = finite(form.maxRssMb)
  const bootstrapMs = hookTimeoutMs(form.bootstrapTimeoutSeconds, undefined, BOOTSTRAP_TIMEOUT_MS)
  const baseline = inheritBaseline(defaults)
  const onDemand = onDemandPayload(form.onDemandEnabled, form.onDemandIdleMinutes)

  // A policy group is compared as a whole, against the same baseline.
  const groups = diffFields(
    {
      restart: defaults?.restart ?? SCHEMA_RESTART,
      health: defaults?.health ?? SCHEMA_HEALTH,
      stop: defaults?.stop ?? SCHEMA_STOP,
    },
    { restart: form.restart, health: form.health, stop: form.stop },
  )

  const flat = diffFields(baseline, {
    args: linesToArray(form.args),
    cwd: form.cwd.trim().length > 0 ? form.cwd.trim() : '.',
    env: textToEnv(form.env),
    dataEnvs: textToEnv(form.dataEnvs),
    dependsOn: commaList(form.dependsOn),
    envFile: form.envFile.trim(),
    backupPaths: linesToArray(form.backupPaths),
    backupIgnoreGenerated: form.backupIgnoreGenerated,
    resources: { maxRssBytes: rssMb > 0 ? Math.round(rssMb * 1024 * 1024) : 0 },
    // The select offers `local` and `lan` only; `SelectField` speaks plain strings.
    bind: form.bind,
    enabled: form.enabled,
    autostart: form.autostart,
    persistent: form.persistent,
    onPortConflict: form.onPortConflict,
    // Blank means "inherit", and a value equal to the default is left out too.
    logBufferLines: finite(form.logBufferLines) > 0 ? finite(form.logBufferLines) : baseline.logBufferLines,
  })

  return {
    ...flat,
    ...groups,
    id: form.id.trim(),
    ...(form.label.trim().length === 0 ? {} : { label: form.label.trim() }),
    command: form.command.trim(),
    ...(form.port === null || Number.isNaN(form.port) ? {} : { port: form.port }),
    ...(onDemand === null ? {} : { onDemand }),
    ...(form.bootstrapEnabled
      ? {
          bootstrap: {
            command: form.bootstrapCommand.trim(),
            args: linesToArray(form.bootstrapArgs),
            env: textToEnv(form.bootstrapEnv),
            timeoutMs: bootstrapMs >= 1000 ? bootstrapMs : BOOTSTRAP_TIMEOUT_MS,
            runOnce: form.bootstrapRunOnce,
          },
        }
      : {}),
  }
}

/** A field the form can point at, so the dialog can focus and flag it rather than only print text. */
export type AddServerField = 'id' | 'command' | 'bootstrapCommand' | 'port'

export interface AddServerProblem {
  key: string
  field: AddServerField
}

/**
 * The first thing that stops this form from being created, and which field it is, so the dialog can
 * focus and flag it.
 */
export function addServerProblem(form: AddServerForm): AddServerProblem | null {
  if (form.id.trim().length === 0)
    return { key: VALIDATION_KEYS.idRequired, field: 'id' }
  if (!ID_PATTERN.test(form.id.trim()))
    return { key: VALIDATION_KEYS.idPattern, field: 'id' }
  if (form.command.trim().length === 0)
    return { key: VALIDATION_KEYS.commandRequired, field: 'command' }
  if (form.bootstrapEnabled && form.bootstrapCommand.trim().length === 0)
    return { key: VALIDATION_KEYS.bootstrapCommand, field: 'bootstrapCommand' }
  const port = addServerPortError(form.port)
  return port === null ? null : { key: port, field: 'port' }
}
