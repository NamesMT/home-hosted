import type { BackupCopiesView, BackupCopy, BackupOffsiteConfig } from '#src/shared/contracts'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { logger } from '#src/helpers/logger'
import { acquireStateLock } from '#src/helpers/restore-lock'
import { resolveTemplates } from '#src/helpers/template'
import { outputSummary, runArgvCommand } from '#src/providers/argv-command'
import { backupCopiesFileSchema } from '#src/shared/contracts'
import { errorMessage } from '#src/shared/error-message'

/**
 * Copies finished archives to a second place through a command the person supplies. One at a time, in
 * the background, and never able to touch or fail the local archive.
 */

export interface OffsiteArchive {
  name: string
  /** Its absolute path on this machine. */
  file: string
  encrypted: boolean
  automatic: boolean
}

/**
 * The off-site copy started failing, or works again: one event per change, never one per archive.
 * Only automatic archives move it — whoever takes one by hand is there to see the result — and it
 * survives a restart, so a recovery is reported by a later run too.
 */
export interface BackupCopyStateChange {
  state: 'failing' | 'recovered'
  /** The archive whose copy changed it. */
  archive: string
  at: number
  /** When it started failing. */
  since: number
  /** `failing` only. May quote the command's last output lines. */
  reason?: string
}

type StoredCopies = typeof backupCopiesFileSchema.infer

const LOCK_RETRY_MS = 1000
const INTERRUPTED = 'the panel stopped before the copy finished'

/** Why these settings cannot copy an archive, or null. Asked at save and again before each copy. */
export function offsiteProblem(config: BackupOffsiteConfig): string | null {
  if (config.command.trim().length === 0)
    return 'the off-site copy names no program to run'
  // A command naming no archive sends something this service neither chose nor checked for encryption.
  if (!config.args.some(arg => arg.includes('{archive}')))
    return 'the off-site copy arguments must contain {archive}, the path of the archive to send'
  if (config.verify.command.trim().length === 0 && (config.verify.expectSha256 || config.verify.args.length > 0))
    return 'the check of the off-site copy names no program to run'
  return null
}

export class OffsiteCopies {
  private running: OffsiteArchive | null = null
  /** At most one per kind: a copy slower than its schedule must not pile up archives. */
  private readonly waiting = new Map<'automatic' | 'manual', OffsiteArchive>()
  private worker: Promise<void> | null = null
  private readonly abort = new AbortController()
  private stored: StoredCopies | null = null

  constructor(private readonly options: {
    dataRoot: string
    getConfig: () => BackupOffsiteConfig | undefined
    onStateChange?: (change: BackupCopyStateChange) => void
  }) {}

  /** Queues a finished archive. Never throws and never waits. */
  submit(archive: OffsiteArchive): void {
    if (this.abort.signal.aborted || this.options.getConfig()?.enabled !== true)
      return
    const kind = archive.automatic ? 'automatic' : 'manual'
    const replaced = this.waiting.get(kind)
    if (replaced !== undefined)
      this.record(replaced, { status: 'skipped', reason: `${archive.name} was ready before its turn came` })
    this.waiting.set(kind, archive)
    this.worker ??= this.drain()
  }

  /** Whether an archive is being sent or is about to be, so retention leaves it alone. */
  holds(name: string): boolean {
    return this.running?.name === name || [...this.waiting.values()].some(archive => archive.name === name)
  }

  /** Resolves once nothing is queued: the CLI, whose process ends after it, waits here. */
  async idle(): Promise<void> {
    while (this.worker !== null)
      await this.worker
  }

  /** Kills a running copy. Its record already says it was interrupted. */
  dispose(): void {
    this.waiting.clear()
    this.abort.abort()
  }

  /** The status for the state frame: memory only. */
  view(): BackupCopiesView {
    const { last, failing } = this.load()
    return {
      ...(this.running === null ? {} : { running: this.running.name }),
      ...(last === undefined ? {} : { last: this.current(last) }),
      ...(failing === undefined || this.options.getConfig()?.enabled !== true ? {} : { failing }),
    }
  }

  /** What is known about one archive's copy. */
  of(name: string): BackupCopy | undefined {
    const known = this.load().copies.find(copy => copy.archive === name)
    return known === undefined ? undefined : this.current(known)
  }

  /** The record of a running copy says "interrupted" in case the panel dies; it has not. */
  private current(copy: BackupCopy): BackupCopy {
    return this.running?.name === copy.archive
      ? { archive: copy.archive, automatic: copy.automatic, at: copy.at, status: 'running' }
      : copy
  }

  private async drain(): Promise<void> {
    while (!this.abort.signal.aborted) {
      const next = this.waiting.get('automatic') ?? this.waiting.get('manual')
      if (next === undefined)
        break
      try {
        await this.copy(next)
      }
      catch (error) {
        logger.error('the off-site backup copy failed', error)
      }
      finally {
        this.running = null
        // Still there when it never got the lock.
        for (const [kind, archive] of this.waiting) {
          if (archive === next)
            this.waiting.delete(kind)
        }
      }
    }
    // In the same step as the empty check, so an archive submitted next starts a new worker.
    this.worker = null
  }

  private async copy(archive: OffsiteArchive): Promise<void> {
    const lock = await this.lock()
    if (lock === null)
      return
    try {
      const kind = archive.automatic ? 'automatic' : 'manual'
      // A newer one may have taken the slot while this waited for the lock.
      const current = this.waiting.get(kind) ?? archive
      this.waiting.delete(kind)
      const config = this.options.getConfig()
      if (config?.enabled !== true || !fs.existsSync(current.file))
        return

      const refusal = !current.encrypted && !config.allowUnencrypted
        ? 'the archive is not encrypted, and it can hold secrets — encrypt automatic backups, or allow unencrypted copies'
        : null
      if (refusal !== null) {
        this.finish(current, { status: 'refused', reason: refusal })
        return
      }

      this.running = current
      const startedAt = Date.now()
      // Written first, so a panel killed mid-copy does not leave an archive that looks never tried.
      this.record(current, { status: 'failed', reason: INTERRUPTED })
      const failure = offsiteProblem(config) ?? await this.send(current, config).catch((error: unknown) => errorMessage(error))
      if (this.abort.signal.aborted)
        return
      this.running = null
      const durationMs = Date.now() - startedAt
      this.finish(current, failure === null ? { status: config.verify.command.trim().length === 0 ? 'copied' : 'verified', durationMs } : { status: 'failed', reason: failure, durationMs })
    }
    finally {
      lock.release()
    }
  }

  /** Runs the command, then the check when there is one; null when both worked, else the reason. */
  private async send(archive: OffsiteArchive, config: BackupOffsiteConfig): Promise<string | null> {
    const vars = { archive: archive.file, name: archive.name }
    const sent = await runArgvCommand({ command: config.command, args: resolveTemplates(config.args, vars), timeoutMs: config.timeoutMs, signal: this.abort.signal })
    if (!sent.ok)
      return failed('copy', sent)

    const verify = config.verify
    if (verify.command.trim().length === 0)
      return null
    const find = verify.expectSha256 ? await sha256(archive.file) : undefined
    const checked = await runArgvCommand({ command: verify.command, args: resolveTemplates(verify.args, vars), timeoutMs: verify.timeoutMs, signal: this.abort.signal, find })
    if (!checked.ok)
      return failed('verify', checked)
    return find === undefined || checked.found
      ? null
      : `the verify command did not print this archive's SHA-256 (${find}), so the copy may be missing or damaged`
  }

  /** One copy at a time on this state directory: the offline CLI and a panel started meanwhile take turns. */
  private async lock(): Promise<{ release: () => void } | null> {
    while (!this.abort.signal.aborted) {
      const lock = acquireStateLock(this.options.dataRoot, 'backup-copy.lock', 'copy a backup off the machine')
      if (!('heldBy' in lock))
        return lock
      await sleep(LOCK_RETRY_MS, undefined, { signal: this.abort.signal }).catch(() => {})
    }
    return null
  }

  /** Records a final result, and reports the change when it is one. */
  private finish(archive: OffsiteArchive, result: Pick<BackupCopy, 'status' | 'reason' | 'durationMs'>): void {
    const at = Date.now()
    const before = this.load().failing
    const bad = result.status === 'failed' || result.status === 'refused'
    const reason = result.reason ?? 'the copy failed'
    this.record(archive, result, archive.automatic
      ? { failing: bad ? { since: before?.since ?? at, archive: archive.name, reason } : undefined }
      : {})
    // The reason can quote the command's output, so the log only says where to look.
    if (bad)
      logger.warn(`the off-site copy of ${archive.name} ${result.status === 'refused' ? 'was refused' : 'failed'} — \`backup list\` and the Backups page say why`)

    if (!archive.automatic || bad === (before !== undefined))
      return
    try {
      this.options.onStateChange?.(bad
        ? { state: 'failing', archive: archive.name, at, since: at, reason }
        : { state: 'recovered', archive: archive.name, at, since: before!.since })
    }
    catch (error) {
      logger.error('the off-site copy state could not be reported', error)
    }
  }

  // ------------------------------------------------------------- the state file

  private get file(): string {
    return path.join(this.options.dataRoot, 'backup-copies.json')
  }

  /** Read once: this process is the only writer while it lives, except `record`, which reads again. */
  private load(): StoredCopies {
    this.stored ??= this.read()
    return this.stored
  }

  private read(): StoredCopies {
    try {
      const parsed = backupCopiesFileSchema(JSON.parse(readStateFile(this.file)))
      if (!(parsed instanceof type.errors))
        return parsed
    }
    catch {
      // Missing or damaged: status is worth losing, a backup is not.
    }
    return { copies: [] }
  }

  private record(archive: OffsiteArchive, result: Pick<BackupCopy, 'status' | 'reason' | 'durationMs'>, change: Partial<Pick<StoredCopies, 'failing'>> = {}): void {
    const entry: BackupCopy = { archive: archive.name, automatic: archive.automatic, at: Date.now(), ...result }
    const known = this.read()
    const next: StoredCopies = {
      ...known,
      ...(result.status === 'skipped' ? {} : { last: entry }),
      ...change,
      // Only archives still on disk: retention bounds this file as it bounds them.
      copies: [entry, ...known.copies.filter(copy => copy.archive !== entry.archive && fs.existsSync(path.join(path.dirname(archive.file), copy.archive)))],
    }
    this.stored = next
    try {
      writeFileAtomic(this.file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
    }
    catch (error) {
      logger.warn(`the off-site copy status could not be saved: ${errorMessage(error)}`)
    }
  }
}

async function sha256(file: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  await pipeline(fs.createReadStream(file), hash)
  return hash.digest('hex')
}

function failed(what: 'copy' | 'verify', result: { error?: string, output: string }): string {
  const said = outputSummary(result.output)
  return `the ${what} command failed (${result.error ?? 'no exit code'})${said.length === 0 ? '' : `: ${said}`}`
}
