import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { LineSplitter } from '#src/services/log-buffer'
import { closeOutput, EntryOutput, openOutput, outputFiles, removeOutputFiles } from '#src/services/supervisor/output'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-output-'))
  dirs.push(dir)
  return dir
}

/** Collects lines: asserting on raw text would pass while the panel's buffer showed a torn line. */
function harness(options: { capBytes?: number } = {}) {
  const dir = scratch()
  const files = outputFiles(dir, 'web')
  const opened = openOutput(files)
  const lines: Array<{ stream: string, text: string }> = []
  const splitters = {
    stdout: new LineSplitter((stream, text) => lines.push({ stream, text })),
    stderr: new LineSplitter((stream, text) => lines.push({ stream, text })),
  }
  const reader = new EntryOutput(files, {
    capBytes: () => options.capBytes ?? 8 * 1024 * 1024,
    onText: (stream, text) => splitters[stream].push(stream, text),
  })
  return {
    dir,
    files,
    opened,
    reader,
    lines,
    append: (stream: 'stdout' | 'stderr', text: string): void => {
      fs.appendFileSync(files[stream], text)
    },
    raw: (stream: 'stdout' | 'stderr'): Buffer => fs.readFileSync(files[stream]),
    flush: (): void => {
      splitters.stdout.flush('stdout')
      splitters.stderr.flush('stderr')
    },
  }
}

describe('a child\'s output read back from its file', () => {
  it('reads what the child wrote, split into lines, per stream', () => {
    const h = harness()
    h.append('stdout', 'hello\nworld\n')
    h.append('stderr', 'a warning\n')
    h.reader.poll()

    expect(h.lines).toEqual([
      { stream: 'stdout', text: 'hello' },
      { stream: 'stdout', text: 'world' },
      { stream: 'stderr', text: 'a warning' },
    ])
    h.reader.stop()
  })

  it('keeps output written while nothing was reading, and reads it on the next poll', () => {
    const h = harness()
    h.append('stdout', 'while the panel was gone\n')
    h.reader.poll()
    expect(h.lines.map(line => line.text)).toEqual(['while the panel was gone'])
    h.reader.stop()
  })

  it('carries a line that ends mid-write, then completes it', () => {
    const h = harness()
    h.append('stdout', 'complete\nhalf-writ')
    h.reader.poll()
    expect(h.lines.map(line => line.text), 'the fragment is not a line yet').toEqual(['complete'])

    h.append('stdout', 'ten\n')
    h.reader.poll()
    expect(h.lines.map(line => line.text)).toEqual(['complete', 'half-written'])
    h.reader.stop()
  })

  it('reassembles a multibyte character split across two reads', () => {
    const dir = scratch()
    const file = path.join(dir, 'utf8.out')
    fs.writeFileSync(file, '')
    const text: string[] = []
    const reader = new EntryOutput({ stdout: file, stderr: path.join(dir, 'utf8.err') }, {
      capBytes: () => 1024 * 1024,
      onText: (_stream, chunk) => text.push(chunk),
    })

    const bytes = Buffer.from('café 😀\n', 'utf8')
    const cut = bytes.indexOf(0xC3) + 1
    fs.writeFileSync(file, bytes.subarray(0, cut))
    reader.poll()
    fs.appendFileSync(file, bytes.subarray(cut))
    reader.poll()

    expect(text.join(''), 'the character survived the cut, not U+FFFD').toBe('café 😀\n')
    expect(text.join('')).not.toContain('\uFFFD')
    reader.stop()
  })

  it('empties a drained file past the cap, with no NUL bytes and the next line intact', () => {
    // 26 bytes of line against a 16-byte cap: drained and over it in the same poll.
    const h = harness({ capBytes: 16 })
    h.append('stdout', 'a-first-line-past-the-cap\n')
    h.reader.poll()
    expect(h.lines.map(line => line.text)).toEqual(['a-first-line-past-the-cap'])
    expect(h.raw('stdout').length, 'drained and emptied').toBe(0)

    h.append('stdout', 'after-truncation\n')
    h.reader.poll()

    const raw = h.raw('stdout')
    expect(raw.includes(0), `no NUL hole: ${JSON.stringify(raw.toString('utf8'))}`).toBe(false)
    expect(h.lines.map(line => line.text), 'no torn first line, no lost line').toEqual([
      'a-first-line-past-the-cap',
      'after-truncation',
    ])
    h.reader.stop()
  })

  it('drops the oldest unread bytes when the writer outruns the reader, and says how many', () => {
    const dir = scratch()
    const files = outputFiles(dir, 'web')
    const opened = openOutput(files)
    const kept: string[] = []
    const dropped: Array<{ stream: string, bytes: number }> = []
    const reader = new EntryOutput(files, {
      capBytes: () => 1024,
      onText: (_stream, text) => kept.push(text),
      onDropped: (stream, bytes) => dropped.push({ stream, bytes }),
    })

    // The backlog is far past one poll's 256 KiB budget, the only state polling cannot catch up from.
    const backlog = `${`${'x'.repeat(99)}\n`.repeat(3000)}\n`
    fs.appendFileSync(files.stdout, backlog)
    expect(fs.statSync(files.stdout).size).toBeGreaterThan(262_144)
    reader.poll()

    expect(dropped.length, 'the overrun must be reported').toBe(1)
    expect(dropped[0]!.stream).toBe('stdout')
    expect(dropped[0]!.bytes).toBeGreaterThan(0)
    expect(kept.join('').length, 'something was still read after the drop').toBeGreaterThan(0)
    reader.stop()
    closeOutput(opened)
  })

  it('does not splice a held fragment onto the first line after a drop', () => {
    const dir = scratch()
    const files = outputFiles(dir, 'web')
    const opened = openOutput(files)
    const lines: string[] = []
    const splitter = new LineSplitter((_stream, text) => lines.push(text))
    const reader = new EntryOutput(files, {
      capBytes: () => 1024,
      onText: (stream, text) => splitter.push(stream, text),
      onDropped: () => splitter.discard(),
    })

    fs.appendFileSync(files.stdout, 'PREFIX-')
    reader.poll()
    expect(lines, 'nothing complete yet: the line has no newline').toEqual([])

    fs.appendFileSync(files.stdout, `${'LINE\n'.repeat(80_000)}`)
    reader.poll()
    reader.stop()

    expect(lines.length, 'the surviving lines were read').toBeGreaterThan(0)
    expect(lines[0], 'the first surviving line is the child\'s own').toBe('LINE')
    expect(lines.join('\n'), 'no line may begin with the discarded fragment').not.toContain('PREFIX-')

    closeOutput(opened)
  })

  it('carries a half-written line across a truncation, so the line is not torn', () => {
    const h = harness({ capBytes: 20 })
    h.append('stdout', 'first-part-')
    h.reader.poll()
    expect(h.lines, 'nothing complete yet').toEqual([])

    h.append('stdout', 'second-part-')
    h.reader.poll()
    expect(h.lines, 'still nothing complete').toEqual([])
    expect(h.raw('stdout').length, 'the file was emptied under the reader').toBe(0)

    h.append('stdout', 'end\n')
    h.reader.poll()
    expect(h.lines.map(line => line.text), 'one line, not two fragments').toEqual([
      'first-part-second-part-end',
    ])
    h.reader.stop()
  })

  it('flushes a final line that has no newline when the child exits', () => {
    const h = harness()
    h.append('stdout', 'no-trailing-newline')
    h.reader.stop()
    h.flush()
    expect(h.lines.map(line => line.text)).toEqual(['no-trailing-newline'])
  })

  it('starts cleanly when the file does not exist yet, then picks it up', () => {
    const dir = scratch()
    const files = outputFiles(dir, 'later')
    const lines: string[] = []
    const reader = new EntryOutput(files, {
      capBytes: () => 1024 * 1024,
      onText: (_stream, text) => lines.push(text),
    })
    expect(() => reader.poll()).not.toThrow()
    expect(lines).toEqual([])

    fs.writeFileSync(files.stdout, 'now it exists\n')
    reader.poll()
    expect(lines.join('')).toContain('now it exists')
    reader.stop()
  })

  it('keeps the two streams apart, so a half-written line cannot absorb the other', () => {
    const h = harness()
    h.append('stdout', 'out-partial')
    h.reader.poll()
    h.append('stderr', 'err-line\n')
    h.reader.poll()
    h.append('stdout', '-end\n')
    h.reader.poll()

    expect(h.lines).toEqual([
      { stream: 'stderr', text: 'err-line' },
      { stream: 'stdout', text: 'out-partial-end' },
    ])
    h.reader.stop()
  })

  it('empties the files when a run opens them', () => {
    const dir = scratch()
    const files = outputFiles(dir, 'web')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(files.stdout, 'output of a dead run\n')
    fs.writeFileSync(files.stderr, 'and its errors\n')

    const opened = openOutput(files)
    expect(fs.readFileSync(files.stdout, 'utf8')).toBe('')
    expect(fs.readFileSync(files.stderr, 'utf8')).toBe('')
    closeOutput(opened)
  })

  it('removes both files with the entry', () => {
    const dir = scratch()
    const files = outputFiles(dir, 'web')
    const opened = openOutput(files)
    closeOutput(opened)
    expect(fs.existsSync(files.stdout)).toBe(true)

    removeOutputFiles(files)
    expect(fs.existsSync(files.stdout)).toBe(false)
    expect(fs.existsSync(files.stderr)).toBe(false)
  })

  it('names its files beside the entry state, not among the served logs', () => {
    const files = outputFiles(path.join('/state'), 'web')
    expect(files.stdout).toBe(path.join('/state', 'web.out'))
    expect(files.stderr).toBe(path.join('/state', 'web.err'))
    expect(path.basename(files.stdout)).not.toContain('.log')
    expect(path.basename(files.stderr)).not.toContain('.log')
  })

  it('refuses a directory at an output path and closes earlier stream descriptors', () => {
    const dir = scratch()
    const files = outputFiles(dir, 'web')
    fs.mkdirSync(files.stderr, { recursive: true })
    expect(() => openOutput(files)).toThrow()
    // Cleanup succeeds on Windows too only if stdout was closed after stderr failed.
    fs.rmSync(files.stdout, { force: true })
  })
})

/** Asserted on spawnManaged's options: a revert to 'pipe' is invisible elsewhere, as output still arrives. */
describe('spawnManaged with output descriptors', () => {
  it('gives the child the file descriptors instead of a pipe', async () => {
    const { spawnManaged } = await import('#src/providers/process')
    const dir = scratch()
    const files = outputFiles(dir, 'web')
    const opened = openOutput(files)
    const child = spawnManaged(
      { command: process.execPath, args: ['-e', 'process.stdout.write("via-fd\\n")'], cwd: dir, env: {} },
      { output: opened.fds },
    )
    closeOutput(opened)
    expect(child.stdout, 'a pipe is what the panel dying closes').toBeNull()
    expect(child.stderr).toBeNull()
    await new Promise(resolve => child.once('exit', resolve))
    expect(fs.readFileSync(files.stdout, 'utf8')).toContain('via-fd')
  })

  it('still gives a nanny-spawned child no pipes', async () => {
    const { spawnManaged } = await import('#src/providers/process')
    const child = spawnManaged(
      { command: process.execPath, args: ['-e', ''], cwd: scratch(), env: {} },
      { detached: false },
    )
    expect(child.stdout).not.toBeNull()
    await new Promise(resolve => child.once('exit', resolve))
  })
})
