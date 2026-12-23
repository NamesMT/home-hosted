import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { followLog, readLog, tailLog } from '#src/helpers/daemon-log'

type RunLogsInput = Parameters<typeof import('#src/cli/logs').runLogs>[0]

const dirs: string[] = []

function tempLog(contents: string | null, rotated: string | null = null): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-daemon-log-'))
  dirs.push(dir)
  const file = path.join(dir, 'home-hosted.log')
  if (rotated !== null)
    fs.writeFileSync(`${file}.1`, rotated)
  if (contents !== null)
    fs.writeFileSync(file, contents)
  return file
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

describe('readLog', () => {
  it('reads the tail, and the whole file when asked for no limit', () => {
    const file = tempLog('a\nb\nc\nd\n')
    expect(readLog(file, 2)).toEqual(['c', 'd'])
    expect(readLog(file, 0)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('puts the rotated file before the current one', () => {
    const file = tempLog('new-1\nnew-2\n', 'old-1\nold-2\n')
    expect(readLog(file, 3)).toEqual(['old-2', 'new-1', 'new-2'])
    expect(readLog(file, 0)).toEqual(['old-1', 'old-2', 'new-1', 'new-2'])
  })

  it('reads every rotation a server log has, not only `.1`', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-rotations-'))
    dirs.push(dir)
    const file = path.join(dir, 'web.log')
    for (const index of [3, 2, 1]) {
      const lines = Array.from({ length: 5 }, (_, i) => `r${index}-${i}`)
      fs.writeFileSync(`${file}.${index}`, `${lines.join('\n')}\n`)
    }
    fs.writeFileSync(file, `${Array.from({ length: 2 }, (_, i) => `cur-${i}`).join('\n')}\n`)

    const all = readLog(file, 0)
    expect(all).toHaveLength(17)
    expect(all[0]).toBe('r3-0')
    expect(all.at(-1)).toBe('cur-1')
    expect(readLog(file, 8).at(-1)).toBe('cur-1')
    expect(readLog(file, 8)[0]).toBe('r2-4')
  })

  it('orders rotations numerically, not as text', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-rotations-sort-'))
    dirs.push(dir)
    const file = path.join(dir, 'x.log')
    for (const index of [1, 2, 9, 10])
      fs.writeFileSync(`${file}.${index}`, `r${index}\n`)
    fs.writeFileSync(file, 'cur\n')

    expect(readLog(file, 0)).toEqual(['r10', 'r9', 'r2', 'r1', 'cur'])
  })

  it('does not invent a trailing blank line', () => {
    expect(readLog(tempLog('only\n'), 0)).toEqual(['only'])
  })

  it('is empty, not an error, when there is no log at all', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-daemon-log-'))
    dirs.push(dir)
    expect(readLog(path.join(dir, 'missing.log'), 10)).toEqual([])
  })

  it('reads a log shorter than the limit without padding or throwing', () => {
    expect(readLog(tempLog('one\n'), 50)).toEqual(['one'])
  })
})

describe('tailLog', () => {
  it('returns the last lines as one string, and nothing for a missing file', () => {
    const file = tempLog('a\nb\nc\n')
    expect(tailLog(file, 2)).toBe('b\nc')
    expect(tailLog(path.join(path.dirname(file), 'nope.log'))).toBe('')
  })
})

describe('runLogs', () => {
  // `daemonLogPath` resolves `$HHOSTED_HOME` at import, so each case sets its own home and re-imports.
  const savedHome = process.env.HHOSTED_HOME

  afterEach(() => {
    if (savedHome === undefined)
      delete process.env.HHOSTED_HOME
    else
      process.env.HHOSTED_HOME = savedHome
    vi.resetModules()
  })

  async function captureStreams(home: string, input: RunLogsInput): Promise<{ stdout: string, stderr: string }> {
    process.env.HHOSTED_HOME = home
    vi.resetModules()
    const { runLogs } = await import('#src/cli/logs')
    const out: string[] = []
    const err: string[] = []
    const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      out.push(String(chunk))
      return true
    })
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      err.push(String(chunk))
      return true
    })
    try {
      await runLogs(input)
    }
    finally {
      outSpy.mockRestore()
      errSpy.mockRestore()
    }
    return { stdout: out.join(''), stderr: err.join('') }
  }

  async function capture(home: string, input: RunLogsInput): Promise<string> {
    return (await captureStreams(home, input)).stdout
  }

  function home(contents: string | null, rotated: string | null = null): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-logs-cli-'))
    dirs.push(dir)
    fs.mkdirSync(path.join(dir, '.hh', '.logs'), { recursive: true })
    if (rotated !== null)
      fs.writeFileSync(path.join(dir, '.hh', '.logs', 'home-hosted.log.1'), rotated)
    if (contents !== null)
      fs.writeFileSync(path.join(dir, '.hh', '.logs', 'home-hosted.log'), contents)
    return dir
  }

  it('writes the lines, prefixed by the path it read', async () => {
    const root = home('first\nsecond\n')
    const output = await capture(root, { lines: '2' })
    expect(output).toContain('second')
    expect(output).toContain(path.join('.hh', '.logs', 'home-hosted.log'))
  })

  it('honours `all`', async () => {
    const root = home('old\nnew\n', 'rotated\n')
    expect(await capture(root, { lines: 'all' })).toContain('rotated')
  })

  it('emits JSON a script can read', async () => {
    const root = home('only\n')
    const parsed = JSON.parse(await capture(root, { json: true }))
    expect(parsed.lines).toEqual(['only'])
    expect(parsed.path).toContain('home-hosted.log')
  })

  it('says so plainly when the panel has not written anything yet', async () => {
    const root = home(null)
    expect(await capture(root, {})).toContain('no output yet')
  })

  it('reads no file outside the logs directory, whatever the id or workspace says', async () => {
    const root = home('panel console\n')
    fs.writeFileSync(path.join(root, '.hh', 'outside.log'), 'must not be read\n')
    const cases: RunLogsInput[] = [
      { id: '../../outside' },
      { id: '..\\..\\outside' },
      { id: 'web', workspace: '../..' },
      { id: 'default/../../outside' },
      { id: 'Web' },
      { id: '/' },
      // An empty variable is not a request for the panel console.
      { id: '' },
      { id: ' ' },
    ]
    for (const input of cases) {
      process.exitCode = 0
      const { stdout, stderr } = await captureStreams(root, input)
      expect(process.exitCode, JSON.stringify(input)).toBe(1)
      expect(stdout, JSON.stringify(input)).toBe('')
      expect(stderr, JSON.stringify(input)).toMatch(/invalid (?:id|workspace)|the id is empty/)
    }
    process.exitCode = 0
  })

  describe('filters', () => {
    const at = (minutesAgo: number): number => Date.now() - minutesAgo * 60_000
    const row = (ts: number, stream: string, text: string): string => `${JSON.stringify({ ts, stream, text })}\n`

    /** `media` holds `db`; `default` holds `web`, whose log spans one rotation. */
    function serverHome(): string {
      const root = home('Panel up\nother\n')
      const hh = path.join(root, '.hh')
      fs.writeFileSync(path.join(hh, 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }, { id: 'media', label: 'Media' }] }))
      for (const [workspace, id] of [['default', 'web'], ['media', 'db']] as const) {
        fs.mkdirSync(path.join(hh, workspace, '.logs'), { recursive: true })
        fs.writeFileSync(path.join(hh, workspace, 'servers.config.json'), JSON.stringify({ servers: [{ id }] }))
      }
      const web = path.join(hh, 'default', '.logs', 'web.log')
      fs.writeFileSync(`${web}.1`, row(at(300), 'stderr', 'ERROR one') + row(at(200), 'stdout', 'fine'))
      fs.writeFileSync(web, `${row(at(90), 'stderr', 'Error two')
      + Array.from({ length: 80 }, (_, i) => row(at(60), 'stdout', `noise ${i}`)).join('')
      + row(at(5), 'stderr', 'error three') + row(at(4), 'system', 'exited with code 1')}torn "error" row\n`)
      fs.writeFileSync(path.join(hh, 'media', '.logs', 'db.log'), row(at(1), 'stdout', 'db says hi'))
      return root
    }
    const texts = (stdout: string): string[] => stdout.trimEnd().split('\n').slice(1)

    it('searches the whole rotation first, then keeps the last lines', async () => {
      const root = serverHome()
      expect(texts(await capture(root, { id: 'web', search: ' error ' }))).toEqual(['ERROR one', 'Error two', 'error three', 'torn "error" row'])
      const cut = await capture(root, { id: 'web', search: 'error', lines: '2' })
      expect(texts(cut)).toEqual(['error three', 'torn "error" row'])
      expect(cut).toContain('the last 2 of 4 matching lines')
    })

    it('does not match the JSON around the text', async () => {
      expect(await capture(serverHome(), { id: 'web', search: 'stderr' })).toContain('no line matches')
    })

    it('combines --stream and --since', async () => {
      const root = serverHome()
      expect(texts(await capture(root, { id: 'web', stream: 'stderr', since: '2h' }))).toEqual(['Error two', 'error three'])
      expect(texts(await capture(root, { id: 'web', stream: 'system' }))).toEqual(['exited with code 1'])
    })

    it('keeps raw rows in --json and counts the matches, only when it filtered', async () => {
      const root = serverHome()
      const answer = JSON.parse(await capture(root, { id: 'web', search: 'error', lines: '2', json: true })) as { lines: string[], matched: number }
      expect(answer.matched).toBe(4)
      expect(JSON.parse(answer.lines[0]!)).toMatchObject({ stream: 'stderr', text: 'error three' })
      expect(JSON.parse(await capture(root, { id: 'web', json: true }))).not.toHaveProperty('matched')
    })

    it('puts the date before a line with --timestamps', async () => {
      const lines = texts(await capture(serverHome(), { id: 'web', timestamps: true, lines: '2' }))
      expect(lines[0]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} exited with code 1$/)
      expect(lines[1], 'a row with no time stays as it is').toBe('torn "error" row')
    })

    it('takes <workspace>/<id>, and says where an unknown id lives', async () => {
      const root = serverHome()
      expect(await capture(root, { id: 'media/db' })).toContain('db says hi')
      const { stdout, stderr } = await captureStreams(root, { id: 'db' })
      process.exitCode = 0
      expect(stdout).toBe('')
      expect(stderr).toContain('it is in `media/db`')
    })

    it('searches the panel console, and refuses there what a plain text line cannot answer', async () => {
      const root = serverHome()
      expect(texts(await capture(root, { search: 'PANEL' }))).toEqual(['Panel up'])
      for (const input of [{ stream: 'stderr' }, { since: '1h' }, { timestamps: true }]) {
        const { stdout, stderr } = await captureStreams(root, input)
        expect(process.exitCode).toBe(1)
        expect(stdout).toBe('')
        expect(stderr).toContain('needs a server id')
        process.exitCode = 0
      }
    })

    it('refuses flags that contradict each other', async () => {
      const root = serverHome()
      for (const input of [{ since: '1h', follow: true }, { timestamps: true, json: true }]) {
        expect((await captureStreams(root, { id: 'web', ...input })).stdout).toBe('')
        expect(process.exitCode, JSON.stringify(input)).toBe(1)
        process.exitCode = 0
      }
    })

    it('follows only the lines that match, the opening ones included', async () => {
      const root = serverHome()
      process.env.HHOSTED_HOME = root
      vi.resetModules()
      const { runLogs } = await import('#src/cli/logs')
      const written: string[] = []
      const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
        written.push(String(chunk))
        return true
      }) as never)
      try {
        const running = runLogs({ id: 'web', follow: true, search: 'error', stream: 'stderr', lines: '1' })
        await new Promise(resolve => setTimeout(resolve, 300))
        const log = path.join(root, '.hh', 'default', '.logs', 'web.log')
        // Torn across two polls: the row must be judged whole.
        const late = row(at(0), 'stderr', 'late error')
        fs.appendFileSync(log, row(at(0), 'stdout', 'error on stdout') + late.slice(0, 20))
        await new Promise(resolve => setTimeout(resolve, 400))
        fs.appendFileSync(log, late.slice(20))
        await new Promise(resolve => setTimeout(resolve, 400))
        process.emit('SIGINT')
        await running
      }
      finally {
        spy.mockRestore()
      }
      expect(written.join('')).toBe('error three\nlate error\n')
    })
  })

  it('refuses a count that is not a whole number of at least 1', async () => {
    const root = home(`${Array.from({ length: 200 }, (_, i) => `line-${i}`).join('\n')}\n`)

    for (const raw of ['seven', '1e3', '0x10', '12abc', '3.7', '0', '-1', '']) {
      for (const json of [false, true]) {
        process.exitCode = 0
        const streams = await captureStreams(root, { lines: raw, json })
        expect(process.exitCode, `--lines "${raw}"`).toBe(1)
        expect(streams.stdout, `--lines "${raw}" printed an answer`).toBe('')
        expect(streams.stderr).toContain('--lines takes a whole number')
      }
    }
    process.exitCode = 0
  })

  it('still honours a real count and `all`', async () => {
    const root = home(`${Array.from({ length: 200 }, (_, i) => `line-${i}`).join('\n')}\n`)
    const printed = async (raw: string): Promise<number> =>
      (await capture(root, { lines: raw })).split('\n').filter(line => line.startsWith('line-')).length

    expect(await printed('5')).toBe(5)
    expect(await printed('150')).toBe(150)
    expect(await printed('all')).toBe(200)
  })

  it('the follow form shows the same opening lines as the one-shot form', async () => {
    const root = home(`${Array.from({ length: 200 }, (_, i) => `line-${i}`).join('\n')}\n`)

    async function opening(input: { lines?: string }): Promise<number> {
      const written: string[] = []
      const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
        written.push(String(chunk))
        return true
      }) as never)

      try {
        process.env.HHOSTED_HOME = root
        vi.resetModules()
        const { runLogs } = await import('#src/cli/logs')
        const running = runLogs({ ...input, follow: true })
        // `followLog` writes its opening burst before its first poll, so 600 ms only has to outlast that.
        await new Promise(resolve => setTimeout(resolve, 600))
        process.emit('SIGINT')
        await running
      }
      finally {
        spy.mockRestore()
      }

      return written.join('').split('\n').filter(line => line.startsWith('line-')).length
    }

    expect(await opening({ lines: 'all' }), '`all` means everything, in either form').toBe(200)
    expect(await opening({ lines: '150' }), 'a real count is honoured').toBe(150)
    expect(await opening({}), 'and the default is still the default').toBe(50)
  })

  it('accepts surrounding whitespace on a real count', async () => {
    // A 200-line file, longer than the default 50, so a fallback to the default would change the count.
    const root = home(`${Array.from({ length: 200 }, (_, i) => `line-${i}`).join('\n')}\n`)
    const printed = (await capture(root, { lines: ' 2 ' })).split('\n').filter(line => line.startsWith('line-')).length
    expect(printed).toBe(2)
  })

  /** Skipped on Windows, which does not honour `chmod`. A `skipIf`, not an early return, which would report a pass. */
  it.skipIf(process.platform === 'win32')('says the log is unreadable rather than claiming the panel wrote nothing', async () => {
    const root = home('written by someone else\n')
    const file = path.join(root, '.hh', '.logs', 'home-hosted.log')

    fs.chmodSync(file, 0o000)
    try {
      const { stdout, stderr } = await captureStreams(root, {})
      expect(stderr, 'the refusal belongs on stderr, not in the answer').toContain('cannot read')
      expect(stderr).toContain(file)
      expect(stdout, 'stdout carries only an answer, and there is none to give').toBe('')

      const json = JSON.parse(await capture(root, { json: true })) as { lines?: unknown[], error?: string }
      expect(json.error, 'the JSON form must report the refusal, not an empty log').toBe('unreadable')
      expect(json.lines).toBeUndefined()
    }
    finally {
      fs.chmodSync(file, 0o644)
    }
  })

  it('still treats a missing log as the ordinary empty case', async () => {
    const root = home(null)
    const output = await capture(root, {})
    expect(output).toContain('no output yet')
    expect(output).not.toContain('cannot read')
  })

  it('emits one JSON object per line when following', async () => {
    const root = home('a\nb\n\nc\n')
    const written: string[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      written.push(String(chunk))
      return true
    }) as never)

    try {
      process.env.HHOSTED_HOME = root
      vi.resetModules()
      const { runLogs } = await import('#src/cli/logs')
      const running = runLogs({ follow: true, json: true })
      await new Promise(resolve => setTimeout(resolve, 600))
      process.emit('SIGINT')
      await running
    }
    finally {
      spy.mockRestore()
    }

    const parsed = written
      .join('')
      .split('\n')
      .filter(line => line.length > 0)
      .map(line => JSON.parse(line) as { path: string, line: string })

    expect(parsed.length).toBeGreaterThan(0)
    expect(parsed.every(entry => entry.path.endsWith(path.join('.hh', '.logs', 'home-hosted.log')))).toBe(true)
    expect(parsed.map(entry => entry.line)).toEqual(['a', 'b', '', 'c'])
  })
})

describe('followLog', () => {
  it('prints what is there, then whatever is appended', async () => {
    const file = tempLog('existing\n')
    const chunks: string[] = []
    const controller = new AbortController()

    const following = followLog(file, 10, chunk => chunks.push(chunk), 25)
    await new Promise(resolve => setTimeout(resolve, 80))
    fs.appendFileSync(file, 'appended\n')
    await new Promise(resolve => setTimeout(resolve, 150))
    process.emit('SIGINT')
    await following
    controller.abort()

    expect(chunks.join('')).toContain('existing')
    expect(chunks.join('')).toContain('appended')
  })

  it('starts again from the top when the log is rotated under it', async () => {
    const file = tempLog('before-rotation\n')
    const chunks: string[] = []
    const following = followLog(file, 10, chunk => chunks.push(chunk), 25)
    await new Promise(resolve => setTimeout(resolve, 80))

    fs.writeFileSync(file, 'after-rotation\n')
    await new Promise(resolve => setTimeout(resolve, 150))
    process.emit('SIGINT')
    await following

    expect(chunks.join('')).toContain('after-rotation')
  })
})

describe('followLog preserves what it reads', () => {
  async function followWriting(writes: Array<[string, number]>): Promise<string> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-follow-'))
    dirs.push(dir)
    const file = path.join(dir, 'app.log')
    fs.writeFileSync(file, '')
    const chunks: string[] = []
    const following = followLog(file, 10, chunk => chunks.push(chunk), 20)
    await new Promise(resolve => setTimeout(resolve, 50))
    for (const [text, wait] of writes) {
      fs.appendFileSync(file, text)
      await new Promise(resolve => setTimeout(resolve, wait))
    }
    process.emit('SIGINT')
    await following
    return chunks.join('')
  }

  it('keeps a blank line that a poll caught at the end of a chunk', async () => {
    expect(await followWriting([['a\n\n', 150], ['b\n', 150]])).toBe('a\n\nb\n')
  })

  it('keeps a run of blank lines', async () => {
    expect(await followWriting([['x\n\n\n\n', 150], ['y\n', 150]])).toBe('x\n\n\n\ny\n')
  })

  it('keeps a partial line, without duplicating or dropping it', async () => {
    expect(await followWriting([['hel', 120], ['lo\n', 150]])).toBe('hello\n')
  })
})

describe('readLog reads only the tail it needs', () => {
  function numbered(prefix: string, count: number): string {
    return Array.from({ length: count }, (_, index) => `${prefix} ${index}\n`).join('')
  }

  function readEverything(file: string, lines: number): string[] {
    const parts: string[] = []
    for (const candidate of [`${file}.1`, file]) {
      try {
        parts.push(fs.readFileSync(candidate, 'utf8'))
      }
      catch { /* missing is normal */ }
    }
    const all = parts.join('').split('\n')
    if (all.at(-1) === '')
      all.pop()
    return lines > 0 ? all.slice(-lines) : all
  }

  function rotatedPair(rotated: string, current: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-readlog-'))
    dirs.push(dir)
    const file = path.join(dir, 'app.log')
    if (rotated !== '__missing__')
      fs.writeFileSync(`${file}.1`, rotated)
    if (current !== '__missing__')
      fs.writeFileSync(file, current)
    return file
  }

  /** Includes a `.1` with no trailing newline, whose last line joins the current file's first. */
  it('returns exactly what reading everything would, across the awkward shapes', () => {
    const shapes: Array<[string, string, string]> = [
      ['both empty', '', ''],
      ['only the current file', '', 'a\nb\nc\n'],
      ['only the rotation', 'x\ny\n', ''],
      ['neither file exists', '__missing__', '__missing__'],
      ['neither ends in a newline', 'x\ny', 'a\nb'],
      ['the rotation has no trailing newline', 'x\ny', 'a\nb\n'],
      ['the current file has no trailing newline', 'x\ny\n', 'a\nb'],
      ['blank lines at the join', 'p\n\n\n\n', '\n\n\nq\n'],
      ['a line longer than one read block', `${'x'.repeat(200_000)}\ntail\n`, 'a\nb\n'],
      ['CRLF line endings', 'a\r\nb\r\n', 'c\r\nd\r\n'],
      ['one line each', 'one\n', 'two\n'],
      // Past one 64 KB block, so the backwards read loops; distinct lines, so a wrongly kept partial line shows.
      ['many lines across blocks', numbered('rot', 9000), numbered('cur', 9000)],
      ['a long line ending mid-block', `${'x'.repeat(90_000)}\n${`${'y'.repeat(70_000)}\n`}`, 'a\nb\n'],
    ]

    for (const [name, rotated, current] of shapes) {
      const file = rotatedPair(rotated, current)
      for (const lines of [0, 1, 2, 3, 5, 50, 100_000]) {
        expect(readLog(file, lines), `${name}, lines=${lines}`).toEqual(readEverything(file, lines))
      }
    }
  })

  it('does not read the whole file to answer for fifty lines', async () => {
    // Asserts bounded allocation, not a wall-clock number, which would be flaky on CI.
    const line = 'x'.repeat(200)
    const file = rotatedPair(`${line}\n`.repeat(20_000), `${line}\n`.repeat(20_000))
    const before = process.memoryUsage().heapUsed
    const tail = readLog(file, 50)
    const grew = (process.memoryUsage().heapUsed - before) / 1e6
    expect(tail).toHaveLength(50)
    expect(grew, `heap grew ${grew.toFixed(1)} MB for a 50-line tail`).toBeLessThan(5)
  })
})
