import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createZip, extractZip, isInvalidPassword, isZipArchive, listZip } from '#src/providers/archive'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function tempDir(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-archive-'))
  cleanups.push(() => fs.promises.rm(dir, { recursive: true, force: true }))
  return dir
}

describe('createZip', () => {
  it('zips a tree, leaving out a directory that vanishes mid-walk', async () => {
    const root = await tempDir()
    const out = path.join(root, '..', `${path.basename(root)}.zip`)
    cleanups.push(() => fs.promises.rm(out, { force: true }))

    fs.mkdirSync(path.join(root, 'keep'), { recursive: true })
    fs.writeFileSync(path.join(root, 'keep', 'a.txt'), 'a')
    // A directory that exists for the stat that classifies it, then is gone by the readdir.
    const doomed = path.join(root, 'doomed')
    fs.mkdirSync(doomed, { recursive: true })
    const realReaddir = fs.readdirSync
    const spy = (target: fs.PathLike, ...rest: unknown[]): string[] => {
      if (String(target) === doomed) {
        fs.rmSync(doomed, { recursive: true, force: true })
        throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
      }
      return realReaddir(target, ...(rest as []))
    }
    const patched = spy as unknown as typeof fs.readdirSync
    fs.readdirSync = patched
    try {
      await createZip(root, out)
    }
    finally {
      fs.readdirSync = realReaddir
    }

    expect(isZipArchive(out)).toBe(true)
    const names = (await listZip(out)).map(entry => entry.name)
    expect(names).toContain('keep/a.txt')
    expect(names.some(name => name.startsWith('doomed/') && name !== 'doomed/')).toBe(false)
  })
})

describe('an interrupted archive', () => {
  it('never leaves a file under the final name, nor its partial', async () => {
    const root = await tempDir()
    const outDir = await tempDir()
    const out = path.join(outDir, 'backup.zip')
    fs.writeFileSync(path.join(root, 'a.txt'), 'some bytes to read')

    vi.spyOn(fs, 'createReadStream').mockImplementation((() => new Readable({
      read() {
        this.destroy(new Error('disk went away'))
      },
    })) as unknown as typeof fs.createReadStream)
    try {
      await expect(createZip(root, out)).rejects.toThrow()
    }
    finally {
      vi.restoreAllMocks()
    }

    expect(fs.readdirSync(outDir), 'a failed archive leaves nothing that reads as a backup').toEqual([])
  })

  it('lets the event loop run while it walks the tree', async () => {
    const root = await tempDir()
    const out = path.join(await tempDir(), 'backup.zip')
    for (const name of ['a', 'b', 'c'])
      fs.writeFileSync(path.join(root, `${name}.txt`), name)

    // Every slice is over budget, so a walk that yields at all yields between entries.
    let clock = performance.now()
    vi.spyOn(performance, 'now').mockImplementation(() => clock += 1000)
    let turns = 0
    let turn = setImmediate(function spin() {
      turns++
      turn = setImmediate(spin)
    })
    const seen: number[] = []
    const statSync = fs.statSync
    vi.spyOn(fs, 'statSync').mockImplementation(((target: fs.PathLike, ...rest: unknown[]) => {
      if (String(target).startsWith(root))
        seen.push(turns)
      return (statSync as (...args: unknown[]) => unknown)(target, ...rest)
    }) as never)
    try {
      await createZip(root, out)
    }
    finally {
      clearImmediate(turn)
      vi.restoreAllMocks()
    }

    expect(seen, 'the walk reached every entry').toHaveLength(3)
    expect(new Set(seen).size, 'a walk in one synchronous run stalls the panel for the whole tree').toBeGreaterThan(1)
    expect((await listZip(out)).map(entry => entry.name)).toEqual(['a.txt', 'b.txt', 'c.txt'])
  })
})

describe('permission bits survive the round trip', () => {
  // Windows has no POSIX permission bits, so neither the fixture nor the assertion means anything there.
  it.runIf(process.platform !== 'win32')('writes each entry\'s mode into the archive', async () => {
    const dir = await tempDir()
    const src = path.join(dir, 'src')
    fs.mkdirSync(path.join(src, 'private'), { recursive: true })
    fs.writeFileSync(path.join(src, 'run.sh'), '#!/bin/sh\n')
    fs.writeFileSync(path.join(src, 'private', 'api.key'), 'token\n')
    fs.chmodSync(path.join(src, 'run.sh'), 0o755)
    fs.chmodSync(path.join(src, 'private', 'api.key'), 0o600)
    fs.chmodSync(path.join(src, 'private'), 0o700)

    const zip = path.join(dir, 'out.zip')
    await createZip(src, zip)

    const byName = new Map((await listZip(zip)).map(entry => [entry.name, entry]))
    expect(byName.get('run.sh')?.mode, 'the executable bit must travel').toBe(0o100755)
    expect(byName.get('private/api.key')?.mode).toBe(0o100600)
    expect(byName.get('private/')?.mode).toBe(0o040700)
  })

  it.runIf(process.platform !== 'win32')('restores the mode each entry carried, including a directory\'s', async () => {
    const dir = await tempDir()
    const src = path.join(dir, 'src')
    fs.mkdirSync(path.join(src, 'locked'), { recursive: true })
    fs.writeFileSync(path.join(src, 'locked', 'z.txt'), 'z\n')
    fs.writeFileSync(path.join(src, 'api.key'), 'token\n')
    fs.chmodSync(path.join(src, 'api.key'), 0o600)
    fs.chmodSync(path.join(src, 'locked'), 0o700)

    const zip = path.join(dir, 'out.zip')
    await createZip(src, zip)
    const out = path.join(dir, 'out')
    await extractZip(zip, out, { names: ['api.key', 'locked/', 'locked/z.txt'] })

    expect(fs.statSync(path.join(out, 'api.key')).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.join(out, 'locked')).mode & 0o777).toBe(0o700)
    expect(fs.readFileSync(path.join(out, 'locked', 'z.txt'), 'utf8')).toBe('z\n')
  })

  it('never restores a setuid, setgid or sticky bit from an archive', async () => {
    const dir = await tempDir()
    const src = path.join(dir, 'src')
    fs.mkdirSync(src, { recursive: true })
    fs.writeFileSync(path.join(src, 'tool'), '#!/bin/sh\n')
    fs.chmodSync(path.join(src, 'tool'), 0o755)

    const zip = path.join(dir, 'out.zip')
    const { ZipWriter, Uint8ArrayWriter, Uint8ArrayReader } = await import('@zip.js/zip.js')
    const writer = new ZipWriter(new Uint8ArrayWriter())
    await writer.add('tool', new Uint8ArrayReader(new TextEncoder().encode('#!/bin/sh\n')), { unixMode: 0o104755 })
    fs.writeFileSync(zip, await writer.close())

    try {
      await extractZip(zip, path.join(dir, 'out'), { names: ['tool'] })
      const mode = fs.statSync(path.join(dir, 'out', 'tool')).mode & 0o7777
      expect(mode & 0o4000, 'setuid must not survive').toBe(0)
      expect(mode & 0o2000, 'setgid must not survive').toBe(0)
      expect(mode & 0o1000, 'the sticky bit must not survive').toBe(0)
    }
    catch (error) {
      // A platform without POSIX modes has nothing to assert here; the skip is explicit.
      if ((error as NodeJS.ErrnoException).code === 'EPERM')
        return
      throw error
    }
  })
})

describe('a declared tree is the capture boundary', () => {
  it('leaves out a link that resolves outside the declared path', async () => {
    const dir = await tempDir()
    const inside = path.join(dir, 'data')
    const outside = path.join(dir, 'outside')
    fs.mkdirSync(inside, { recursive: true })
    fs.mkdirSync(outside, { recursive: true })
    fs.writeFileSync(path.join(inside, 'a.txt'), 'in\n')
    fs.writeFileSync(path.join(outside, 'passwd.txt'), 'OUTSIDE\n')
    fs.symlinkSync(outside, path.join(inside, 'escape-dir'))
    fs.symlinkSync(path.join(outside, 'passwd.txt'), path.join(inside, 'escape-file'))

    const zip = path.join(dir, 'out.zip')
    await createZip(inside, zip)
    const names = (await listZip(zip)).map(entry => entry.name)

    expect(names).toContain('a.txt')
    expect(names.filter(name => name.includes('escape'))).toEqual([])
  })

  it('still captures a link that stays inside the declared path, once', async () => {
    const dir = await tempDir()
    const root = path.join(dir, 'data')
    fs.mkdirSync(path.join(root, 'releases', 'v5'), { recursive: true })
    fs.writeFileSync(path.join(root, 'releases', 'v5', 'big.bin'), 'payload\n')
    fs.symlinkSync(path.join(root, 'releases', 'v5'), path.join(root, 'current'))

    const zip = path.join(dir, 'out.zip')
    await createZip(root, zip)
    const names = (await listZip(zip)).map(entry => entry.name)
    const copies = names.filter(name => name.endsWith('big.bin'))

    expect(copies).toHaveLength(1)
    // `current` sorts before `releases`, so the link's path is the one that is kept.
    expect(copies[0]).toBe('current/big.bin')
  })

  it('captures the target of a declared root that is itself a symlink', async () => {
    const dir = await tempDir()
    const real = path.join(dir, 'real-disk')
    fs.mkdirSync(real, { recursive: true })
    fs.writeFileSync(path.join(real, 'db.sqlite'), 'DB\n')
    const link = path.join(dir, 'datalink')
    fs.symlinkSync(real, link)

    const zip = path.join(dir, 'out.zip')
    await createZip(link, zip)

    expect((await listZip(zip)).map(entry => entry.name)).toContain('db.sqlite')
  })
})

describe('telling a wrong password from an unreadable archive', () => {
  it('recognises the rejection zip.js raises for a bad password', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-pw-'))
    try {
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'src', 'a.txt'), 'secret\n')
      const zip = path.join(dir, 'out.zip')
      await createZip(path.join(dir, 'src'), zip, { password: 'right' })

      let thrown: unknown
      try {
        await extractZip(zip, path.join(dir, 'out'), { names: ['a.txt'], password: 'wrong' })
      }
      catch (error) {
        thrown = error
      }
      expect(thrown, 'a wrong password must throw').toBeDefined()
      expect(isInvalidPassword(thrown), `recognised from: ${(thrown as Error).message}`).toBe(true)
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not mistake an unreadable archive for a wrong password', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-pw-'))
    try {
      // zip.js reports a missing file without naming it, so the filename's "password" never reaches the message.
      const missing = path.join(dir, 'my-password-backup.zip')
      let thrown: unknown
      try {
        await extractZip(missing, path.join(dir, 'out'), { names: ['global/settings.json'] })
      }
      catch (error) {
        thrown = error
      }
      expect(thrown, 'a missing archive must throw').toBeDefined()
      expect(isInvalidPassword(thrown), `must not read as a wrong password: ${(thrown as Error).message}`).toBe(false)

      // Asserted directly too: Linux's message names the path, while macOS says `Unable to open file as blob`.
      expect(isInvalidPassword(new Error('ENOENT: no such file or directory, stat \'/tmp/x/my-password-backup.zip\'')), 'a path is not a password rejection').toBe(false)
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
