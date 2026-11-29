import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { ensureStateDir } from '#src/helpers/paths'

export interface WriteFileOptions {
  /** Applied to the temp file before the rename, so secrets never exist world-readable. */
  mode?: number
}

/** Write via a temp file in the same directory, then rename: readers never see a half-written file. */
export function writeFileAtomic(file: string, content: string, options: WriteFileOptions = {}): void {
  ensureStateDir(path.dirname(file))
  // Unique per call: two writes to one file in one process would otherwise share a temp name.
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    fs.writeFileSync(tmp, content, options.mode === undefined ? undefined : { mode: options.mode })
    if (options.mode !== undefined)
      fs.chmodSync(tmp, options.mode)
    fs.renameSync(tmp, file)
  }
  catch (error) {
    fs.rmSync(tmp, { force: true })
    throw error
  }
}
