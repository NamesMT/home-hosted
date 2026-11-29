import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { setImmediate } from 'node:timers/promises'
import { DetailedError } from '@namesmt/utils'

const SLICE_MS = 10

/**
 * A checkpoint that yields to the event loop once `SLICE_MS` of synchronous work has passed. Sync
 * calls in slices, because per-call `fs.promises` round trips are far slower on many small files.
 */
export function eventLoopSlicer(): () => Promise<void> {
  let since = performance.now()
  return async () => {
    if (performance.now() - since < SLICE_MS)
      return
    await setImmediate()
    since = performance.now()
  }
}

/**
 * `fs.cpSync(source, target, { recursive: true, force: true, filter })`, yielding between entries.
 *
 * The two roots are dereferenced: a declared `data -> /mnt/disk/data` *is* the data. Links *below*
 * the roots are untouched.
 */
export async function copyTree(source: string, target: string, filter: (source: string, target: string) => boolean): Promise<void> {
  const slice = eventLoopSlicer()
  const visit = async (from: string, to: string): Promise<void> => {
    if (!filter(from, to))
      return
    await slice()
    const stats = fs.lstatSync(from)
    if (!stats.isDirectory()) {
      fs.cpSync(from, to, { recursive: true, force: true })
      return
    }
    const existing = fs.lstatSync(to, { throwIfNoEntry: false })
    if (existing !== undefined && !existing.isDirectory())
      throw new DetailedError(`cannot overwrite non-directory ${to} with directory ${from}`, { statusCode: 400, code: 'CONFIG_COPY_CONFLICT' })
    if (existing === undefined)
      fs.mkdirSync(to)
    for (const name of fs.readdirSync(from))
      await visit(path.join(from, name), path.join(to, name))
    if (existing === undefined)
      fs.chmodSync(to, stats.mode)
  }
  fs.mkdirSync(path.dirname(target), { recursive: true })
  await visit(realpathOr(source), realpathOr(target))
}

function realpathOr(target: string): string {
  try {
    return fs.realpathSync(target)
  }
  catch {
    return target
  }
}
