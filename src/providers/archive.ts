import type { FileEntry } from '@zip.js/zip.js'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { Readable, Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { BlobReader, configure, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { eventLoopSlicer } from '#src/helpers/copy-tree'

/**
 * `Readable.toWeb` and zip.js type `ReadableStream` under different declarations depending on the
 * tsconfig; these aliases take the one zip.js expects.
 */
type ZipInput = Parameters<ZipWriter<unknown>['add']>[1]
type ZipOutput = ConstructorParameters<typeof ZipWriter>[0] & { abort: (reason?: unknown) => Promise<void> }
type ZipDataOutput = Parameters<FileEntry['getData']>[0]

/**
 * Backups are ordinary zip files, openable by any archive manager and written by pure-JS zip.js.
 * A password means WinZip AES-256 (AE-2), not legacy ZipCrypto.
 */

// Deterministic, in-process codecs: a bundled CLI has no worker file to load.
configure({ useWebWorkers: false })

const ZIPS = [
  [0x50, 0x4B, 0x03, 0x04],
  [0x50, 0x4B, 0x05, 0x06],
  [0x50, 0x4B, 0x07, 0x08],
]

/** Recognised by content, never by the file's name. */
export function isZipArchive(file: string): boolean {
  let fd: number | null = null
  try {
    fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(4)
    const read = fs.readSync(fd, head, 0, 4, 0)
    return read === 4 && ZIPS.some(magic => magic.every((byte, index) => head[index] === byte))
  }
  catch {
    return false
  }
  finally {
    if (fd !== null)
      fs.closeSync(fd)
  }
}

export interface ArchiveEntry {
  name: string
  directory: boolean
  encrypted: boolean
  symlink: boolean
  /** Uncompressed size, for callers that cap what they will extract. */
  size: number
  mode?: number
}

/** The central directory is not encrypted, so this works without a password. */
export async function listZip(file: string): Promise<ArchiveEntry[]> {
  const reader = await open(file)
  try {
    const entries = await reader.getEntries()
    return entries.map(entry => ({
      name: entry.filename,
      directory: entry.directory === true,
      encrypted: entry.encrypted === true,
      symlink: entry.symlink === true,
      size: entry.uncompressedSize ?? 0,
      ...(entry.unixMode === undefined ? {} : { mode: entry.unixMode }),
    }))
  }
  finally {
    await reader.close()
  }
}

/**
 * True when the archive rejected the password. Matched on zip.js's exact wording: a missing file
 * whose path contains "password" must not read as a wrong password.
 */
export function isInvalidPassword(error: unknown): boolean {
  return error instanceof Error && /invalid password/i.test(error.message)
}

/**
 * Writes `sourceDir` into `destination`, streaming disk to disk and keeping each entry's permission
 * bits (a `0600` key restored as `0644` would change who can read it). Symlinks may only bring in
 * content from inside the tree (`walk`).
 */
export async function createZip(sourceDir: string, destination: string, options: { password?: string } = {}): Promise<void> {
  // Written beside the destination and renamed on success, so an interrupted run leaves no `.zip`.
  const partial = path.join(path.dirname(destination), `.${path.basename(destination)}.partial`)
  const output = fs.createWriteStream(partial, { mode: 0o600 })
  // Attached up front: a listener added after the web stream ends would wait forever.
  const flushed = finished(output)
  const writer = Writable.toWeb(output) as unknown as ZipOutput
  const zip = new ZipWriter(writer, {
    ...(options.password === undefined ? {} : { password: options.password, encryptionStrength: 3 as const }),
    level: 6,
    keepOrder: true,
  })

  try {
    for (const item of await walk(sourceDir)) {
      const mode = item.mode === null ? {} : { unixMode: item.mode }
      if (item.directory)
        await zip.add(item.name, null, { directory: true, ...mode })
      else if (item.size === 0)
        // An empty file as a plain AE-2 entry makes older tools (p7zip 16.02) report a CRC failure.
        await zip.add(item.name, null, { directory: false, ...mode })
      else
        await zip.add(item.name, Readable.toWeb(fs.createReadStream(item.absolute)) as unknown as ZipInput, mode)
    }
    await zip.close()
    await flushed
    await fs.promises.rename(partial, destination)
  }
  catch (error) {
    await writer.abort(error).catch(() => {})
    // An unobserved rejection (full disk) would take the control plane down.
    await flushed.catch(() => {})
    await fs.promises.rm(partial, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * Extracts the given entries (already validated by the caller) into `destination`. Symbolic links
 * are never recreated. Permission bits are applied after a file is created under a restrictive mode,
 * so a `0600` secret is never world-readable in between.
 */
export async function extractZip(
  file: string,
  destination: string,
  options: { names: string[], password?: string },
): Promise<{ skipped: string[] }> {
  const reader = await open(file, options.password)
  const skipped: string[] = []
  const pendingDirModes: Array<{ target: string, mode: number }> = []

  try {
    const entries = new Map((await reader.getEntries()).map(entry => [entry.filename, entry]))

    for (const name of options.names) {
      const entry = entries.get(name)
      if (entry === undefined) {
        skipped.push(name)
        continue
      }

      const target = path.join(destination, name)
      if (entry.directory) {
        fs.mkdirSync(target, { recursive: true })
        // Applied after the files under it are written, or a `0700` dir would close itself to them.
        const mode = permissionBits(entry.unixMode)
        if (mode !== null)
          pendingDirModes.push({ target, mode })
        continue
      }
      if (entry.symlink) {
        skipped.push(name)
        continue
      }

      fs.mkdirSync(path.dirname(target), { recursive: true })
      await entry.getData(Writable.toWeb(fs.createWriteStream(target, { mode: 0o600 })) as unknown as ZipDataOutput, writeOptions(entry, options.password))
      const mode = permissionBits(entry.unixMode)
      if (mode !== null) {
        try {
          fs.chmodSync(target, mode)
        }
        catch {
          // A filesystem without POSIX modes (FAT, a Windows share) keeps the file: the data matters more than the bit.
        }
      }
    }
  }
  finally {
    await reader.close()
    for (const { target, mode } of pendingDirModes.sort((left, right) => right.target.length - left.target.length)) {
      try {
        fs.chmodSync(target, mode)
      }
      catch {}
    }
    pendingDirModes.length = 0
  }

  return { skipped }
}

function writeOptions(entry: FileEntry, password: string | undefined): { password?: string } {
  return entry.encrypted && password !== undefined ? { password } : {}
}

async function open(file: string, password?: string): Promise<ZipReader<unknown>> {
  // A lazily-read Blob keeps a multi-gigabyte archive out of memory.
  const blob = await fs.openAsBlob(file, { type: 'application/zip' })
  return password === undefined
    ? new ZipReader(new BlobReader(blob))
    : new ZipReader(new BlobReader(blob), { password })
}

interface WalkedFile {
  name: string
  absolute: string
  directory: boolean
  size: number
  mode: number | null
}

/** The permission bits and file type an entry should carry, or `null` where the platform reports none. No owner. */
function archiveMode(stats: fs.Stats): number | null {
  const bits = stats.mode & 0o777
  if (process.platform === 'win32' || bits === 0)
    return null
  return (stats.isDirectory() ? 0o040000 : 0o100000) | bits
}

/**
 * The permission bits for an extracted entry, or `null` when the archive carries none. The file type
 * and setuid/setgid/sticky bits are dropped: an archive may not install a device node or a privileged binary.
 */
function permissionBits(unixMode: number | undefined): number | null {
  if (unixMode === undefined || unixMode === 0)
    return null
  const bits = unixMode & 0o777
  return bits === 0 ? null : bits
}

function isUnderResolved(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative === '' || (!path.isAbsolute(relative) && !relative.startsWith('..'))
}

/**
 * Sorted, deterministic walk with directory loops broken. Best-effort: a directory that vanishes
 * mid-walk is left out rather than failing the backup. A link resolving outside `root` is left out
 * rather than followed, so a declared path cannot capture bytes from outside itself.
 */
async function walk(root: string): Promise<WalkedFile[]> {
  const files: WalkedFile[] = []
  const seen = new Set<string>()
  const slice = eventLoopSlicer()
  let realRoot: string
  try {
    realRoot = fs.realpathSync(root)
  }
  catch {
    return files
  }

  const readDir = (absolute: string): string[] => {
    try {
      return fs.readdirSync(absolute).sort()
    }
    catch {
      return []
    }
  }

  const visit = async (absolute: string, name: string): Promise<void> => {
    await slice()
    let stats: fs.Stats
    try {
      stats = fs.statSync(absolute)
    }
    catch {
      return
    }

    let real: string
    try {
      real = fs.realpathSync(absolute)
    }
    catch {
      return
    }
    if (!isUnderResolved(realRoot, real))
      return

    if (stats.isDirectory()) {
      if (seen.has(real))
        return
      seen.add(real)
      files.push({ name: `${name}/`, absolute, directory: true, size: 0, mode: archiveMode(stats) })
      for (const child of readDir(absolute))
        await visit(path.join(absolute, child), `${name}/${child}`)
      return
    }

    if (stats.isFile())
      files.push({ name, absolute, directory: false, size: stats.size, mode: archiveMode(stats) })
  }

  for (const child of readDir(root))
    await visit(path.join(root, child), child)

  return files
}
