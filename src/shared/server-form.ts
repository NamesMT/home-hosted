import type { BackupHookConfig, HealthConfig, HttpCheckConfig, OnPortConflict, RestartConfig, ServerConfig, ServerStatus, StopConfig } from './contracts'
import type { Patch } from './patch-diff'
import { clonePlain } from './clone'
import { commaList, envToText, linesToArray, textToEnv } from './fields'
import { repairNumbers } from './form-repair'
import { diffServerConfig } from './patch-diff'
import { isRecord } from './shape'
import { joinStepLine, splitStepLines } from './step-line'
import { msToSeconds, secondsToMs } from './ui-format'

/**
 * Editing one server entry, shared by both UIs: config → form → payload → patch. A numeric box that
 * decided nothing (blank or unreadable) falls back to the value the form was **filled** from, never `0`.
 */

export type NumericInput = number | string | null | undefined

export const BOOTSTRAP_TIMEOUT_MS = 120_000
export const BACKUP_HOOK_TIMEOUT_MS = 600_000
export const ON_DEMAND_IDLE_MINUTES = 15

export function isBlankInput(raw: NumericInput): boolean {
  if (typeof raw === 'number')
    return false
  return String(raw ?? '').trim().length === 0
}

/** A numeric box as a number; `NaN` when it decided nothing (blank or unreadable). */
export function readFormNumber(raw: NumericInput): number {
  if (typeof raw === 'number')
    return raw
  const text = String(raw ?? '').trim()
  return text.length === 0 ? Number.NaN : Number(text)
}

type Loose<T, N> = { [K in keyof T]-?: T[K] extends number ? N : T[K] }

export interface HookForm<N extends NumericInput = NumericInput> {
  enabled: boolean
  command: string
  args: string
  /** `KEY=value` per line. */
  env: string
  /** Seconds: the schema floor is 1000 ms, so a sub-second value is never meaningful. */
  timeoutSeconds: N
}

export interface BootstrapForm<N extends NumericInput = NumericInput> extends HookForm<N> {
  runOnce: boolean
}

/** `N` is what the numeric boxes hold: a number field's `number | null`, or an `<input>`'s string. */
export interface ServerEditForm<N extends NumericInput = NumericInput> {
  label: string
  command: string
  cwd: string
  args: string
  env: string
  dataEnvs: string
  backupPaths: string
  backupIgnoreGenerated: boolean
  /** Comma separated. */
  dependsOn: string
  envFile: string
  /** Secret variable **names**, one per line — never a value; values use their own write-only route. */
  secretEnv: string
  /** One deploy step per line: `command arg "an arg with spaces"`. */
  deploySteps: string
  /** The steps that bring the old version back, as `deploySteps`. */
  deployUndo: string
  deployRestart: boolean
  /** The branch whose push deploys; blank for the repository's default one. */
  deployHookBranch: string
  /** Secret **names** the steps may read, one per line. */
  deploySecretEnv: string
  /** MiB; blank is "no guard". */
  maxRssMb: N
  port: N
  bind: string
  onPortConflict: OnPortConflict
  logBufferLines: N
  enabled: boolean
  autostart: boolean
  persistent: boolean
  restart: Loose<RestartConfig, N>
  health: Omit<Loose<HealthConfig, N>, 'http'> & { http: Omit<Loose<HttpCheckConfig, N>, 'expectStatus'> & { expectStatus: N } }
  stop: Loose<StopConfig, N>
  bootstrap: BootstrapForm<N>
  dump: HookForm<N>
  load: HookForm<N>
  /** Started by the first visit through the proxy; `idleMinutes` 0 never stops it. */
  onDemand: { enabled: boolean, idleMinutes: N }
}

function hookForm(hook: { command: string, args: string[], env: Record<string, string>, timeoutMs: number } | null | undefined, defaultMs: number): HookForm<number | null> {
  return {
    enabled: hook !== null && hook !== undefined,
    command: hook?.command ?? '',
    args: (hook?.args ?? []).join('\n'),
    env: envToText(hook?.env ?? {}),
    timeoutSeconds: msToSeconds(hook?.timeoutMs ?? defaultMs),
  }
}

/** Detached: nothing in it aliases `config`. */
export function serverEditForm(config: ServerConfig): ServerEditForm<number | null> {
  return {
    label: config.label ?? '',
    command: config.command,
    cwd: config.cwd,
    args: config.args.join('\n'),
    env: envToText(config.env),
    dataEnvs: envToText(config.dataEnvs),
    backupPaths: config.backupPaths.join('\n'),
    backupIgnoreGenerated: config.backupIgnoreGenerated !== false,
    dependsOn: config.dependsOn.join(', '),
    envFile: config.envFile,
    secretEnv: (config.secretEnv ?? []).join('\n'),
    deploySteps: stepLines(config.deploy?.steps),
    deployUndo: stepLines(config.deploy?.undo),
    deployRestart: config.deploy?.restart !== false,
    deployHookBranch: config.deploy?.hookBranch ?? '',
    deploySecretEnv: (config.deploy?.secretEnv ?? []).join('\n'),
    maxRssMb: config.resources.maxRssBytes > 0 ? Math.round(config.resources.maxRssBytes / 1024 / 1024) : null,
    port: config.port ?? null,
    bind: config.bind,
    onPortConflict: config.onPortConflict,
    logBufferLines: config.logBufferLines,
    enabled: config.enabled,
    autostart: config.autostart,
    persistent: config.persistent === true,
    restart: { ...config.restart },
    health: { ...config.health, http: { ...config.health.http, expectStatus: config.health.http.expectStatus ?? null } },
    stop: { ...config.stop },
    bootstrap: { ...hookForm(config.bootstrap, BOOTSTRAP_TIMEOUT_MS), runOnce: config.bootstrap?.runOnce ?? true },
    dump: hookForm(config.dump, BACKUP_HOOK_TIMEOUT_MS),
    load: hookForm(config.load, BACKUP_HOOK_TIMEOUT_MS),
    onDemand: { enabled: config.onDemand != null, idleMinutes: config.onDemand?.idleMinutes ?? ON_DEMAND_IDLE_MINUTES },
  }
}

/** `null` switches it off; a box that decided nothing keeps the filled minutes. */
export function onDemandPayload(enabled: boolean, idleMinutes: NumericInput, filled?: ServerConfig['onDemand']): { idleMinutes: number } | null {
  if (!enabled)
    return null
  const minutes = readFormNumber(idleMinutes)
  return { idleMinutes: Number.isFinite(minutes) ? minutes : filled?.idleMinutes ?? ON_DEMAND_IDLE_MINUTES }
}

/** A stopped `onDemand` entry that the next visit through its proxy route starts. */
export function isAsleep({ status, config }: { status: ServerStatus, config: Pick<ServerConfig, 'enabled' | 'onDemand' | 'port'> }): boolean {
  return status === 'stopped' && config.enabled && config.onDemand != null && config.port != null
}

/** Keeps the stored ms when the box still shows its rounded value, so an untouched box is no change. */
export function hookTimeoutMs(raw: NumericInput, filledMs: number | undefined, defaultMs: number): number {
  const seconds = readFormNumber(raw)
  const fallback = filledMs ?? defaultMs
  if (!Number.isFinite(seconds) || seconds === msToSeconds(fallback))
    return fallback
  return secondsToMs(seconds)
}

function hookPayload(form: HookForm, filled: BackupHookConfig | null | undefined): Patch | null {
  if (!form.enabled)
    return null
  return {
    command: form.command.trim(),
    args: linesToArray(form.args),
    env: textToEnv(form.env),
    timeoutMs: hookTimeoutMs(form.timeoutSeconds, filled?.timeoutMs, BACKUP_HOOK_TIMEOUT_MS),
    // Replaced whole, so an unedited `waitMs` must be carried or it resets.
    ...(filled?.waitMs === undefined ? {} : { waitMs: filled.waitMs }),
  }
}

function readNumbers(group: Record<string, unknown>, template: Record<string, unknown>): Record<string, unknown> {
  const read: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(group)) {
    const shape = template[key]
    if (isRecord(value) && isRecord(shape))
      read[key] = readNumbers(value, shape)
    else if (typeof shape === 'number')
      read[key] = readFormNumber(value as NumericInput)
    else
      read[key] = value
  }
  return read
}

/** Every cleared box put back to the filled value. */
function lifecycle<T>(group: object, filled: T): T {
  const read = readNumbers(group as Record<string, unknown>, filled as Record<string, unknown>)
  return repairNumbers(read, filled as Record<string, unknown>) as T
}

type DeploySteps = NonNullable<ServerConfig['deploy']>['steps']

/** The steps as their box shows them. */
function stepLines(steps: DeploySteps | undefined): string {
  return (steps ?? []).map(step => joinStepLine([step.command, ...step.args])).join('\n')
}

/** The quote a step box never closes, for the page to refuse the save with. */
export function unclosedStepQuote(form: Pick<ServerEditForm, 'deploySteps' | 'deployUndo'>): string | null {
  for (const box of [form.deploySteps, form.deployUndo]) {
    const steps = splitStepLines(box)
    if (!Array.isArray(steps))
      return steps.quote
  }
  return null
}

/** A box as steps, each keeping the `cwd`/`timeoutMs` of the one in its place. `null` when it cannot be read. */
function readSteps(box: string, filled: DeploySteps | undefined) {
  const steps = splitStepLines(box)
  return !Array.isArray(steps)
    ? null
    : steps.map((words, index) => {
        const [command = '', ...args] = words.map(word => word.text)
        const previous = filled?.[index]
        return {
          command,
          args,
          ...(previous?.cwd === undefined ? {} : { cwd: previous.cwd }),
          ...(previous?.timeoutMs === undefined ? {} : { timeoutMs: previous.timeoutMs }),
        }
      })
}

/** `null` removes the group (the schema refuses an empty step list). */
function deployPayload(form: ServerEditForm, filled: ServerConfig) {
  const steps = readSteps(form.deploySteps, filled.deploy?.steps)
  const undo = readSteps(form.deployUndo, filled.deploy?.undo)
  if (steps?.length === 0)
    return null
  const secretEnv = linesToArray(form.deploySecretEnv)
  return {
    // Steps that cannot be read are never guessed at: the schema refuses an empty list too.
    steps: steps ?? [],
    ...(undo === null || (undo.length === 0 && filled.deploy?.undo === undefined) ? {} : { undo }),
    restart: form.deployRestart,
    // Left out rather than sent empty, so an entry that never had it is unchanged by a save.
    ...(secretEnv.length === 0 && filled.deploy?.secretEnv === undefined ? {} : { secretEnv }),
    ...(form.deployHookBranch.trim() === '' && filled.deploy?.hookBranch === undefined ? {} : { hookBranch: form.deployHookBranch.trim() }),
  }
}

/** The whole entry as the form now describes it; a box that decided nothing falls back to `filled`. */
export function serverEditPayload(form: ServerEditForm, filled: ServerConfig): Patch {
  const maxRssMb = readFormNumber(form.maxRssMb)
  const logBufferLines = readFormNumber(form.logBufferLines)
  const expectStatus = form.health.http.expectStatus
  const health = lifecycle<HealthConfig>({ ...form.health, http: { ...form.health.http, expectStatus: undefined } }, filled.health)
  return {
    // `null` removes the label; `''` would be stored, and `label ?? id` does not fire on it.
    label: form.label.trim().length === 0 ? null : form.label.trim(),
    command: form.command.trim(),
    cwd: form.cwd.trim() === '' ? '.' : form.cwd.trim(),
    args: linesToArray(form.args),
    env: textToEnv(form.env),
    dataEnvs: textToEnv(form.dataEnvs),
    backupPaths: linesToArray(form.backupPaths),
    backupIgnoreGenerated: form.backupIgnoreGenerated,
    dependsOn: commaList(form.dependsOn),
    envFile: form.envFile.trim(),
    secretEnv: linesToArray(form.secretEnv),
    deploy: deployPayload(form, filled),
    resources: { maxRssBytes: Number.isFinite(maxRssMb) && maxRssMb > 0 ? Math.round(maxRssMb * 1024 * 1024) : 0 },
    port: isBlankInput(form.port) ? null : readFormNumber(form.port),
    bind: form.bind.trim(),
    onPortConflict: form.onPortConflict,
    logBufferLines: Number.isFinite(logBufferLines) ? logBufferLines : filled.logBufferLines,
    enabled: form.enabled,
    autostart: form.autostart,
    persistent: form.persistent,
    restart: lifecycle(form.restart, filled.restart),
    health: {
      ...health,
      // `null` clears the exact-status check; a blank box means "any below".
      http: { ...health.http, expectStatus: isBlankInput(expectStatus) ? null : readFormNumber(expectStatus) },
    },
    stop: lifecycle(form.stop, filled.stop),
    bootstrap: form.bootstrap.enabled
      ? {
          command: form.bootstrap.command.trim(),
          args: linesToArray(form.bootstrap.args),
          env: textToEnv(form.bootstrap.env),
          timeoutMs: hookTimeoutMs(form.bootstrap.timeoutSeconds, filled.bootstrap?.timeoutMs, BOOTSTRAP_TIMEOUT_MS),
          runOnce: form.bootstrap.runOnce,
        }
      : null,
    dump: hookPayload(form.dump, filled.dump),
    load: hookPayload(form.load, filled.load),
    onDemand: onDemandPayload(form.onDemand.enabled, form.onDemand.idleMinutes, filled.onDemand),
  }
}

/** The payload minus everything equal to the **filled** snapshot, not live state. */
export function serverEditPatch(form: ServerEditForm, filled: ServerConfig): Patch {
  return diffServerConfig(filled, serverEditPayload(form, filled))
}

/** By value: the control plane re-creates every config object on each frame. */
export function isLiveConfigChange(next: unknown, snapshot: unknown): boolean {
  if (next === null || next === undefined)
    return false
  return JSON.stringify(next) !== JSON.stringify(snapshot ?? null)
}

/**
 * `refill` when the config moved and the form holds no edits; `notice` when it holds edits, which
 * are kept and the person told.
 */
export function liveConfigUpdate(next: ServerConfig | null | undefined, filled: ServerConfig, dirty: boolean): 'keep' | 'refill' | 'notice' {
  if (!isLiveConfigChange(next, filled))
    return 'keep'
  return dirty ? 'notice' : 'refill'
}

export function fillSnapshot(config: ServerConfig): ServerConfig {
  return clonePlain(config)
}
