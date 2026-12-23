import type { RestoreLock } from '#src/helpers/restore-lock'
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
  /** A person asked for this copy, so no newer archive takes its place. */
  asked?: boolean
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
  /** Finished archives wait at most one per kind: a copy slower than its schedule must not pile them up. */
  private readonly waiting: OffsiteArchive[] = []
  private worker: Promise<void> | null = null
  private readonly abort = new AbortController()
  private stored: StoredCopies | null = null

  constructor(private readonly options: {
    dataRoot: string
    getConfig: () => BackupOffsiteConfig | undefined
  }) {}

  /** Queues a finished archive. Never throws and never waits. */
  submit(archive: OffsiteArchive): void {
    if (this.abort.signal.aborted || this.options.getConfig()?.enabled !== true)
      return
    const older = archive.asked === true ? -1 : this.waiting.findIndex(entry => entry.asked !== true && entry.automatic === archive.automatic)
    if (older !== -1) {
      const [replaced] = this.waiting.splice(older, 1)
      this.record(replaced!, { status: 'skipped', reason: `${archive.name} was ready before its turn came` })
    }
    this.waiting.push(archive)
    this.worker ??= this.drain()
  }

  /** Whether the panel stopped before this archive's copy ended, which nobody was told. */
  interrupted(name: string): boolean {
    const copy = this.of(name)
    return copy?.status === 'failed' && copy.reason === INTERRUPTED
  }

  /** Whether an archive is being sent or is about to be, so retention leaves it alone. */
  holds(name: string): boolean {
    return this.running?.name === name || this.waiting.some(archive => archive.name === name)
  }

  /** Resolves once nothing is queued: the CLI, whose process ends after it, waits here. */
  async idle(): Promise<void> {
    while (this.worker !== null)
      await this.worker
  }

  /** Kills a running copy, whose record already says it was interrupted, and says the same of those waiting. */
  dispose(): void {
    for (const archive of this.waiting.splice(0))
      this.record(archive, { status: 'failed', reason: INTERRUPTED })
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
    while (!this.abort.signal.aborted && this.waiting.length > 0) {
      try {
        await this.copyNext()
      }
      catch (error) {
        logger.error('the off-site backup copy failed', error)
      }
      finally {
        this.running = null
      }
    }
    // In the same step as the empty check, so an archive submitted next starts a new worker.
    this.worker = null
  }

  /** The next to send: a scheduled archive, then a fresh one, then those a person asked for, in order. */
  private take(): OffsiteArchive | undefined {
    const rank = (entry: OffsiteArchive): number => (entry.asked === true ? 2 : entry.automatic ? 0 : 1)
    const next = this.waiting.toSorted((a, b) => rank(a) - rank(b))[0]
    if (next !== undefined)
      this.waiting.splice(this.waiting.indexOf(next), 1)
    return next
  }

  private async copyNext(): Promise<void> {
    const lock = await this.lock().catch((error: unknown) => {
      // Dropped, or the worker would try the same one for ever.
      this.take()
      throw error
    })
    if (lock === null)
      return
    try {
      // Only now: a newer archive may have replaced one while this waited for the lock.
      const current = this.take()
      if (current === undefined)
        return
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
      const failure = offsiteProblem(config) ?? await this.send(current, config, lock).catch((error: unknown) => errorMessage(error))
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
  private async send(archive: OffsiteArchive, config: BackupOffsiteConfig, lock: RestoreLock): Promise<string | null> {
    const started = (timeoutMs: number) => (pid: number): void => {
      try {
        lock.startedChild(pid, timeoutMs)
      }
      catch (error) {
        // The lock still names this process, which is enough unless it is killed. The copy goes on.
        logger.warn('could not write the running copy into its lock file', error)
      }
    }
    const vars = { archive: archive.file, name: archive.name }
    const sent = await runArgvCommand({ command: config.command.trim(), args: resolveTemplates(config.args, vars), timeoutMs: config.timeoutMs, signal: this.abort.signal, onStart: started(config.timeoutMs) })
    if (!sent.ok)
      return failed('copy', sent, printable(sent.stderr) || printable(sent.stdout))

    const verify = config.verify
    if (verify.command.trim().length === 0)
      return null
    const find = verify.expectSha256 ? await sha256(archive.file) : undefined
    const checked = await runArgvCommand({ command: verify.command.trim(), args: resolveTemplates(verify.args, vars), timeoutMs: verify.timeoutMs, signal: this.abort.signal, find, onStart: started(verify.timeoutMs) })
    if (!checked.ok)
      // Never its stdout: a check may print the archive itself.
      return failed('verify', checked, printable(checked.stderr))
    return find === undefined || checked.found
      ? null
      : `the verify command did not print this archive's SHA-256 (${find}), so the copy may be missing or damaged`
  }

  /** One copy at a time on this state directory: the offline CLI and a panel started meanwhile take turns. */
  private async lock(): Promise<RestoreLock | null> {
    while (!this.abort.signal.aborted) {
      const lock = acquireStateLock(this.options.dataRoot, 'backup-copy.lock', 'copy a backup off the machine')
      if (!('heldBy' in lock))
        return lock
      await sleep(LOCK_RETRY_MS, undefined, { signal: this.abort.signal }).catch(() => {})
    }
    return null
  }

  /** Records a final result. Only an automatic archive moves `failing`: whoever takes one by hand sees the result. */
  private finish(archive: OffsiteArchive, result: Pick<BackupCopy, 'status' | 'reason' | 'durationMs'>): void {
    const bad = result.status === 'failed' || result.status === 'refused'
    const reason = result.reason ?? 'the copy failed'
    this.record(archive, result, archive.automatic
      ? { failing: bad ? { since: this.load().failing?.since ?? Date.now(), archive: archive.name, reason } : undefined }
      : {})
    // The reason can quote the command's output, so the log only says where to look.
    if (bad)
      logger.warn(`the off-site copy of ${archive.name} ${result.status === 'refused' ? 'was refused' : 'failed'} — \`backup list\` and the Backups page say why`)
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

function failed(what: 'copy' | 'verify', result: { error?: string }, said: string): string {
  return `the ${what} command failed (${result.error ?? 'no exit code'})${said.length === 0 ? '' : `: ${said}`}`
}

/** A summary of output that is text; a program that writes data to its output gets none. */
function printable(output: string): string {
  const said = outputSummary(output)
  return /[\p{Cc}\uFFFD]/u.test(said) ? '' : said
}
