import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { jobProblems, JobStore, liftJobsDocument } from '#src/config/jobs'

const dirs: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function store(): JobStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-jobs-'))
  dirs.push(dir)
  return new JobStore(path.join(dir, 'jobs.config.json'))
}

function job(overrides: Record<string, unknown> = {}) {
  return { id: 'backup', command: 'node', args: ['backup.js'], schedule: '0 3 * * *', ...overrides } as never
}

/** A hand edit: the store sees it on the next `refresh()`, as its file watch calls it. */
function handEdit(jobs: JobStore, document: unknown): void {
  fs.writeFileSync(jobs.path, typeof document === 'string' ? document : JSON.stringify(document))
  // A same-size rewrite within the same millisecond would keep the stamp; move the mtime on.
  const later = new Date(Date.now() + 5000)
  fs.utimesSync(jobs.path, later, later)
  jobs.refresh()
}

describe('the jobs store', () => {
  it('starts empty, and writes the file with its meta stamp', () => {
    const jobs = store()
    expect(jobs.list()).toEqual([])
    expect(jobs.read().fileError).toBeNull()

    jobs.add(job())
    expect(jobs.list()).toHaveLength(1)

    const raw = JSON.parse(fs.readFileSync(jobs.path, 'utf8')) as { meta: { writtenBy: string, schema: number } }
    expect(raw.meta.writtenBy).toBe('home-hosted')
    expect(typeof raw.meta.schema).toBe('number')
  })

  it('refuses a duplicate id, because an id names a log file and run history', () => {
    const jobs = store()
    jobs.add(job())
    expect(() => jobs.add(job())).toThrow(/already exists/)
  })

  it('refuses a schedule that does not parse, and keeps the file as it was', () => {
    const jobs = store()
    jobs.add(job())

    expect(() => jobs.add(job({ id: 'broken', schedule: '0 99 * * *' }))).toThrow(/schedule/)
    expect(jobs.list().map(entry => entry.id), 'the good job is untouched').toEqual(['backup'])
  })

  it('refuses a name declared twice in secretEnv', () => {
    const jobs = store()
    expect(() => jobs.add(job({ secretEnv: ['A', 'A'] }))).toThrow(/twice/)
  })

  it('updates one in place, and clears a label or description with null', () => {
    const jobs = store()
    jobs.add(job({ label: 'Nightly', description: 'dumps the db' }))
    const updated = jobs.update('backup', { label: null, description: null, schedule: '30 4 * * *' })
    expect(updated?.schedule).toBe('30 4 * * *')
    expect(updated).not.toHaveProperty('label')
    expect(updated).not.toHaveProperty('description')
    expect(jobs.update('ghost', { schedule: '0 1 * * *' })).toBeNull()
  })

  it('removes one, and reports whether it was there', () => {
    const jobs = store()
    jobs.add(job())
    expect(jobs.remove('backup')).toBe(true)
    expect(jobs.remove('backup')).toBe(false)
    expect(jobs.list()).toEqual([])
  })

  it('refuses to write over a file it cannot parse', () => {
    const jobs = store()
    jobs.add(job())
    handEdit(jobs, '{ "jobs": [ { "id": ')

    expect(jobs.read().fileError).toMatch(/not readable JSON/)
    expect(() => jobs.add(job({ id: 'another' }))).toThrow(/not readable JSON/)
    expect(fs.readFileSync(jobs.path, 'utf8'), 'the broken file is left alone').toContain('"id": ')
  })
})

describe('one broken job', () => {
  it('is a row with a problem, and the jobs beside it still load', () => {
    const jobs = store()
    handEdit(jobs, { jobs: [
      { id: 'good', command: 'true', schedule: '0 3 * * *' },
      { id: 'typo', command: 'true', schedule: '0 99 * * *' },
      { id: 'extra', command: 'true', schedule: '0 3 * * *', retries: 3 },
      { id: 'good', command: 'true', schedule: '0 4 * * *' },
      'not an object',
    ] })

    expect(jobs.list().map(entry => entry.id)).toEqual(['good'])
    const broken = jobs.read().entries.filter(entry => !entry.ok)
    expect(broken.map(entry => entry.ok ? '' : entry.id)).toEqual(['typo', 'extra', 'good', '#5'])
    expect(broken.map(entry => entry.ok ? '' : entry.problem).join('\n')).toMatch(/hour[\s\S]*retries[\s\S]*already has the id[\s\S]*object/)
    expect(jobs.read().fileError).toBeNull()
  })

  it('survives a write to another job, exactly as the person left it', () => {
    const jobs = store()
    const typo = { id: 'typo', command: 'true', schedule: '0 99 * * *', note: 'mine' }
    handEdit(jobs, { jobs: [typo] })
    jobs.add(job())

    const raw = JSON.parse(fs.readFileSync(jobs.path, 'utf8')) as { jobs: unknown[] }
    expect(raw.jobs[0]).toEqual(typo)
  })

  it('can be fixed by a patch', () => {
    const jobs = store()
    handEdit(jobs, { jobs: [{ id: 'typo', command: 'true', schedule: '0 99 * * *' }] })
    expect(jobs.update('typo', { schedule: '0 9 * * *' })?.schedule).toBe('0 9 * * *')
    expect(jobs.list().map(entry => entry.id)).toEqual(['typo'])
  })
})

describe('reading from memory', () => {
  it('reads the file once, not on every list: the tick and the state frame call it every second', () => {
    const jobs = store()
    jobs.add(job())
    const reads = vi.spyOn(fs, 'readFileSync')
    const stats = vi.spyOn(fs, 'statSync')
    for (let index = 0; index < 10; index += 1)
      jobs.list()
    expect(reads).not.toHaveBeenCalled()
    expect(stats).not.toHaveBeenCalled()
  })

  it('sees a hand edit on refresh, and says whether anything changed', () => {
    const jobs = store()
    jobs.add(job())
    expect(jobs.refresh()).toBe(false)
    handEdit(jobs, { jobs: [{ id: 'other', command: 'true', schedule: '0 3 * * *' }] })
    expect(jobs.list().map(entry => entry.id)).toEqual(['other'])
  })
})

describe('timeoutMs from before 0.20', () => {
  it('reads as timeoutSeconds, rounded up, and is written back in the new name', () => {
    const jobs = store()
    handEdit(jobs, { meta: { schema: 2 }, jobs: [{ id: 'old', command: 'true', schedule: '0 3 * * *', timeoutMs: 90_500 }] })
    expect(jobs.get('old')?.timeoutSeconds).toBe(91)

    jobs.update('old', { enabled: false })
    const raw = JSON.parse(fs.readFileSync(jobs.path, 'utf8')) as { jobs: Array<Record<string, unknown>> }
    expect(raw.jobs[0]).toMatchObject({ timeoutSeconds: 91 })
    expect(raw.jobs[0]).not.toHaveProperty('timeoutMs')
  })

  it('names the jobs a lift changes, and leaves the rest alone', () => {
    const { document, lifted } = liftJobsDocument({ jobs: [{ id: 'a', timeoutMs: 1000 }, { id: 'b', timeoutSeconds: 5 }] })
    expect(lifted).toEqual(['a'])
    expect(document.jobs).toEqual([{ id: 'a', timeoutSeconds: 1 }, { id: 'b', timeoutSeconds: 5 }])
  })
})

describe('jobProblems', () => {
  it('names the schedule problem in the terms the person typed', () => {
    expect(jobProblems({ schedule: '0 99 * * *' }).join(' ')).toMatch(/hour/)
    expect(jobProblems({ schedule: '0 3 * * *' })).toEqual([])
  })

  it('refuses a 6-field expression, which would run on a schedule nobody typed', () => {
    expect(jobProblems({ schedule: '0 0 3 * * *' }).join(' ')).toMatch(/6/)
  })

  it('reads a file saved with a BOM, in either UTF-8 or UTF-16', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-jobs-bom-'))
    dirs.push(dir)
    const document = { jobs: [{ id: 'nightly', command: 'node', args: ['-e', '0'], schedule: '0 3 * * *' }] }
    const json = JSON.stringify(document)

    const cases: Array<[string, Buffer]> = [
      ['plain UTF-8', Buffer.from(json)],
      ['UTF-8 with a BOM', Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(json)])],
      ['UTF-16LE with a BOM', Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(json, 'utf16le')])],
    ]
    for (const [label, bytes] of cases) {
      const file = path.join(dir, `${label.replace(/\W+/g, '-')}.json`)
      fs.writeFileSync(file, bytes)
      expect(new JobStore(file).list().map(job => job.id), label).toEqual(['nightly'])
    }
  })
})
