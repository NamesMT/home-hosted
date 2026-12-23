import type { BackupOffsiteConfig } from './contracts'
import { arrayToLines, linesToArray } from './fields'

/** The off-site copy as both settings pages edit it: arguments one per line. */
export interface OffsiteForm {
  enabled: boolean
  command: string
  args: string
  timeoutMs: number
  allowUnencrypted: boolean
  verifyCommand: string
  verifyArgs: string
  verifyTimeoutMs: number
  expectSha256: boolean
}

const HOUR_MS = 3_600_000

/** `undefined` is a panel with no off-site copy set up yet. */
export function offsiteForm(config: BackupOffsiteConfig | undefined): OffsiteForm {
  return {
    enabled: config?.enabled === true,
    command: config?.command ?? '',
    args: arrayToLines(config?.args ?? []),
    timeoutMs: config?.timeoutMs ?? HOUR_MS,
    allowUnencrypted: config?.allowUnencrypted === true,
    verifyCommand: config?.verify?.command ?? '',
    verifyArgs: arrayToLines(config?.verify?.args ?? []),
    verifyTimeoutMs: config?.verify?.timeoutMs ?? HOUR_MS,
    expectSha256: config?.verify?.expectSha256 === true,
  }
}

/** Only what the person changed since the form was filled; undefined when that is nothing. */
export function offsitePatch(filled: OffsiteForm, form: OffsiteForm): Record<string, unknown> | undefined {
  const patch: Record<string, unknown> = {}
  const verify: Record<string, unknown> = {}
  if (form.enabled !== filled.enabled)
    patch.enabled = form.enabled
  if (form.command.trim() !== filled.command.trim())
    patch.command = form.command.trim()
  // Compared as text, so a stored argument the box would trim is not rewritten by another edit.
  if (form.args !== filled.args)
    patch.args = linesToArray(form.args)
  if (form.timeoutMs !== filled.timeoutMs)
    patch.timeoutMs = form.timeoutMs
  if (form.allowUnencrypted !== filled.allowUnencrypted)
    patch.allowUnencrypted = form.allowUnencrypted
  if (form.verifyCommand.trim() !== filled.verifyCommand.trim())
    verify.command = form.verifyCommand.trim()
  if (form.verifyArgs !== filled.verifyArgs)
    verify.args = linesToArray(form.verifyArgs)
  if (form.verifyTimeoutMs !== filled.verifyTimeoutMs)
    verify.timeoutMs = form.verifyTimeoutMs
  if (form.expectSha256 !== filled.expectSha256)
    verify.expectSha256 = form.expectSha256
  if (Object.keys(verify).length > 0)
    patch.verify = verify
  return Object.keys(patch).length === 0 ? undefined : patch
}
