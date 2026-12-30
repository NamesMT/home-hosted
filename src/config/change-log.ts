import type { ActionOrigin, ConfigFileKind } from '#src/shared/contracts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { writeFileAtomic } from '#src/helpers/atomic'
import { ensureStateDir } from '#src/helpers/paths'
import { isRecord } from '#src/shared/shape'

/**
 * What every config write changed, so one change can be undone without losing the ones after it. Kept as
 * differences, not copies of the file. The stores record; `src/api/config-history.ts` lists and undoes.
 */

/** One value that changed. A list whose entries all have an `id` is walked by id; any other is one value. */
export interface ConfigDiff {
  path: string[]
  /** Absent when the change added it. */
  before?: unknown
  /** Absent when the change removed it. */
  after?: unknown
  /** Where a removed list entry was, to put it back there. */
  index?: number
}

export interface ConfigChangeRecord extends ActionOrigin {
  id: string
  at: number
  file: ConfigFileKind
  diffs: ConfigDiff[]
  /** The change this one undid. */
  undoes?: string
}

type Entry = Record<string, unknown> & { id: string }

/** Written by the panel on every save; never a person's change. */
const STAMPS = new Set(['$schema', 'meta'])
const KEEP = 200
/** How long after a CLI save the panel may still read it as a hand edit. */
const SAME_SAVE_MS = 5 * 60_000

function isKeyed(value: unknown): value is Entry[] {
  return Array.isArray(value)
    && value.every(entry => isRecord(entry) && typeof entry.id === 'string')
    && new Set(value.map(entry => (entry as Entry).id)).size === value.length
}

function sameOrder(before: Entry[], after: Entry[]): boolean {
  const kept = (list: Entry[], other: Entry[]): string[] => list.map(entry => entry.id).filter(id => other.some(entry => entry.id === id))
  return isDeepStrictEqual(kept(before, after), kept(after, before))
}

export function diffConfig(before: unknown, after: unknown, at: string[] = []): ConfigDiff[] {
  if (isDeepStrictEqual(before, after))
    return []
  if (isRecord(before) && isRecord(after)) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])]
      .filter(key => at.length > 0 || !STAMPS.has(key))
      // A group or list set for the first time is walked too, so that a later change beside it is no conflict.
      .flatMap(key => diffConfig(Object.hasOwn(before, key) ? before[key] : at.length === 0 && isRecord(after[key]) ? {} : at.length <= 1 && isKeyed(after[key]) ? [] : undefined, after[key], [...at, key]))
  }
  if (isKeyed(before) && isKeyed(after) && sameOrder(before, after)) {
    return [...new Set([...before, ...after].map(entry => entry.id))].flatMap((id) => {
      const index = before.findIndex(entry => entry.id === id)
      const next = after.find(entry => entry.id === id)
      return next === undefined ? [{ path: [...at, id], before: before[index], index }] : diffConfig(before[index], next, [...at, id])
    })
  }
  return [{ path: at, ...(before === undefined ? {} : { before }), ...(after === undefined ? {} : { after }) }]
}

/** A file's whole list in a new order, as the changes to its entries: no call sets the order, and each entry is undone by itself. */
export function splitReordered(diffs: readonly ConfigDiff[]): ConfigDiff[] {
  return diffs.flatMap((diff) => {
    const { path: at, before, after } = diff
    if (at.length !== 1 || !isKeyed(before) || !isKeyed(after))
      return [diff]
    const kept = before.flatMap(entry => after.find(next => next.id === entry.id) ?? [])
    return diffConfig(before, [...kept, ...after.filter(entry => !kept.includes(entry))], at)
  })
}

function read(container: unknown, key: string): unknown {
  if (Array.isArray(container))
    return container.find(entry => isRecord(entry) && entry.id === key)
  return isRecord(container) && Object.hasOwn(container, key) ? container[key] : undefined
}

/**
 * `current` with `diffs` taken back. `conflicts` names what no longer holds the value the change gave it:
 * putting the old one back would discard a later edit, so the caller refuses.
 */
export function undoDiffs(current: unknown, diffs: readonly ConfigDiff[]): { next: unknown, conflicts: string[][] } {
  const next = structuredClone(current)
  const conflicts: string[][] = []
  for (const diff of diffs) {
    const key = diff.path.at(-1)!
    const container = diff.path.slice(0, -1).reduce(read, next)
    if ((!isRecord(container) && !Array.isArray(container)) || !isDeepStrictEqual(read(container, key), diff.after)) {
      conflicts.push(diff.path)
      continue
    }
    const before = structuredClone(diff.before)
    if (!Array.isArray(container)) {
      if (before === undefined)
        delete container[key]
      else
        container[key] = before
      continue
    }
    const at = container.findIndex(entry => isRecord(entry) && entry.id === key)
    if (at === -1)
      container.splice(diff.index ?? container.length, 0, before)
    else
      container.splice(at, 1, ...(before === undefined ? [] : [before]))
  }
  return { next, conflicts }
}

interface ChangeContext {
  origin: ActionOrigin
  undoes?: string
}

const context = new AsyncLocalStorage<ChangeContext>()

/** Runs `work` so that what it saves is recorded as `origin`'s, and as undoing `undoes` (inherited by nested calls). */
export function asChangeOf<T>(origin: ActionOrigin, work: () => T, undoes = context.getStore()?.undoes): T {
  return context.run({ origin, ...(undoes === undefined ? {} : { undoes }) }, work)
}

/** For a file read again because someone edited it: whoever's request noticed is not who did. */
export function asNoRequest<T>(work: () => T): T {
  return context.exit(work)
}

/** For a CLI command that writes the files itself: the rest of this process is that caller. */
export function recordAsCli(client: string | undefined): void {
  context.enterWith({ origin: { actor: client === undefined ? 'user' : 'agent', via: 'cli', ...(client === undefined ? {} : { client }) } })
}

export class ConfigChangeLog {
  constructor(readonly path: string) {}

  /** The log beside a config file: one per workspace, and one for the panel's own settings. */
  static beside(configFile: string): ConfigChangeLog {
    return new ConfigChangeLog(path.join(path.dirname(configFile), '.logs', 'config-changes.ndjson'))
  }

  /** The last `KEEP`, oldest first. A line torn by a crash is skipped. */
  all(): ConfigChangeRecord[] {
    return this.parse(this.text()).slice(-KEEP)
  }

  private text(): string {
    try {
      return fs.readFileSync(this.path, 'utf8')
    }
    catch {
      return ''
    }
  }

  private parse(text: string): ConfigChangeRecord[] {
    return text.split('\n').flatMap((line) => {
      try {
        const record = JSON.parse(line) as ConfigChangeRecord
        return isRecord(record) && typeof record.id === 'string' && Array.isArray(record.diffs) ? [record] : []
      }
      catch {
        return []
      }
    })
  }

  /** Never fails the save it records. `edited`: someone changed the file itself, outside any request. */
  record(file: ConfigFileKind, before: unknown, after: unknown, options: { edited?: boolean } = {}): string | undefined {
    const diffs = diffConfig(before, after)
    if (diffs.length === 0)
      return
    const { origin, undoes } = context.getStore() ?? { origin: options.edited === true ? { actor: 'user' as const, via: 'file' as const } : { actor: 'policy' as const } }
    const at = Date.now()
    const record: ConfigChangeRecord = { id: `${at.toString(36)}${randomBytes(3).toString('hex')}`, at, file, ...origin, ...(undoes === undefined ? {} : { undoes }), diffs }
    try {
      const text = this.text()
      const kept = this.parse(text)
      const last = kept.at(-1)
      // The CLI wrote the file and recorded it, and the panel then read the same change.
      if (options.edited === true && last?.via === 'cli' && last.file === file && at - last.at < SAME_SAVE_MS && isDeepStrictEqual(last.diffs, JSON.parse(JSON.stringify(diffs))))
        return
      ensureStateDir(path.dirname(this.path))
      if (kept.length < KEEP * 1.25)
        // After a torn line, or this record would be lost with it.
        fs.appendFileSync(this.path, `${text === '' || text.endsWith('\n') ? '' : '\n'}${JSON.stringify(record)}\n`, { mode: 0o600 })
      else
        writeFileAtomic(this.path, [...kept.slice(1 - KEEP), record].map(entry => `${JSON.stringify(entry)}\n`).join(''), { mode: 0o600 })
      return record.id
    }
    catch {
      // A full disk loses the undo, not the change.
    }
  }
}
