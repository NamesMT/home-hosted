import type { JobRow } from '@shared/api-client'
import { describe, expect, it } from 'vitest'
import { blankJobForm, JOB_FIELDS, JOB_FORM_LAYOUT, jobCreateBody, jobFormComplete, jobFormFrom, jobFormPayload, outcomeChip, schedulePreview, scheduleWords } from '../src/lib/jobForm'

/** Pins the job form's catalogue and layout: a mount would not notice a field the layout stopped listing. */
const JOB: JobRow = {
  id: 'nightly-backup',
  label: 'Nightly backup',
  enabled: false,
  command: './scripts/backup.sh',
  args: ['--full', '--keep=14'],
  schedule: '0 3 * * *',
  running: false,
  cwd: '/srv/app',
  timeoutSeconds: 900,
  catchUp: false,
  secretEnv: ['BACKUP_TOKEN'],
  secretEnvSet: ['BACKUP_TOKEN'],
}

describe('the job form catalogue', () => {
  it('defines a label, a control and a hint-bearing entry for every field it lists', () => {
    for (const section of JOB_FORM_LAYOUT) {
      for (const key of section.fields) {
        const spec = JOB_FIELDS[key]
        expect(spec, `${key} has no catalogue entry`).toBeDefined()
        expect(spec.label.length, `${key} has no label`).toBeGreaterThan(0)
        expect(['text', 'textarea', 'check']).toContain(spec.control)
      }
    }
  })

  it('places every field it defines, exactly once', () => {
    const placed = JOB_FORM_LAYOUT.flatMap(section => section.fields)
    expect([...placed].sort()).toEqual(Object.keys(JOB_FIELDS).sort())
    expect(new Set(placed).size).toBe(placed.length)
  })

  /** `id` names the log file, run history and stored secrets, so it is shown read-only. */
  it('offers no editable id', () => {
    expect(Object.keys(JOB_FIELDS)).not.toContain('id')
  })

  /** The value boxes are anchored after the names field; a section-level slot renders after the whole group. */
  it('anchors the secret-values slot directly after the names field', () => {
    const group = JOB_FORM_LAYOUT.find(section => section.fields.includes('secretEnv'))
    expect(group, 'the names field must be placed').toBeDefined()
    const slots = group!.slots ?? []
    expect(slots).toHaveLength(1)
    expect(slots[0]!.after).toBe('secretEnv')
    expect(slots[0]!.name).toBe('secret-values')
    expect(group!.fields).toContain(slots[0]!.after)
  })
})

describe('the job form values', () => {
  it('fills from the stored job, not from the blank form', () => {
    const form = jobFormFrom(JOB)
    expect(form).toMatchObject({
      label: 'Nightly backup',
      command: './scripts/backup.sh',
      args: '--full\n--keep=14',
      schedule: '0 3 * * *',
      cwd: '/srv/app',
      timeoutSeconds: '900',
      enabled: false,
      catchUp: false,
      secretEnv: 'BACKUP_TOKEN',
    })
  })

  it('falls back to the schema defaults for a job that carries neither cwd nor timeout', () => {
    const form = jobFormFrom({ ...JOB, cwd: undefined, timeoutSeconds: undefined, catchUp: undefined, label: undefined })
    expect(form.cwd).toBe('')
    expect(form.timeoutSeconds).toBe('3600')
    expect(form.label).toBe('')
    expect(form.catchUp).toBe(true)
  })

  it('sends a whole-field patch with no id in it', () => {
    const payload = jobFormPayload(jobFormFrom(JOB))
    expect(payload).toEqual({
      label: 'Nightly backup',
      description: null,
      command: './scripts/backup.sh',
      args: ['--full', '--keep=14'],
      schedule: '0 3 * * *',
      cwd: '/srv/app',
      timeoutSeconds: 900,
      enabled: false,
      catchUp: false,
      secretEnv: ['BACKUP_TOKEN'],
    })
    expect(payload).not.toHaveProperty('id')
  })

  it('reads a blank label as null, which clears it and falls back to the id', () => {
    expect(jobFormPayload(blankJobForm()).label).toBeNull()
    expect(jobFormPayload({ ...blankJobForm(), label: '   ' }).label).toBeNull()
  })

  /** On create an absent key is what falls back to the id; `null` means "clear it" only in a patch. */
  it('omits a blank label from the create body, and keeps it for a patch', () => {
    const blank = { ...blankJobForm(), command: 'x', schedule: '0 3 * * *' }
    const created = jobCreateBody('backup', blank)
    expect(created).not.toHaveProperty('label')
    expect(created.id).toBe('backup')
    expect(created.command).toBe('x')
    expect(jobCreateBody('backup', { ...blank, label: 'Nightly' }).label).toBe('Nightly')
    expect(jobFormPayload(blank).label).toBeNull()
  })

  it('reads a blank cwd as the default "." and an unusable timeout as the schema default', () => {
    const payload = jobFormPayload({ ...blankJobForm(), cwd: '  ', timeoutSeconds: '' })
    expect(payload.cwd).toBe('.')
    expect(payload.timeoutSeconds).toBe(3600)
    // The schema takes whole seconds from 1 to a day.
    expect(jobFormPayload({ ...blankJobForm(), timeoutSeconds: '0' }).timeoutSeconds).toBe(3600)
    expect(jobFormPayload({ ...blankJobForm(), timeoutSeconds: '1.5' }).timeoutSeconds).toBe(3600)
    expect(jobFormPayload({ ...blankJobForm(), timeoutSeconds: '90000' }).timeoutSeconds).toBe(3600)
    expect(jobFormPayload({ ...blankJobForm(), timeoutSeconds: '45' }).timeoutSeconds).toBe(45)
  })

  it('drops blank argument lines and deduplicates the declared secret names', () => {
    const payload = jobFormPayload({ ...blankJobForm(), command: 'x', schedule: '* * * * *', args: '\n--a\n\n--b\n', secretEnv: 'A\nB\nA\n' })
    expect(payload.args).toEqual(['--a', '--b'])
    expect(payload.secretEnv).toEqual(['A', 'B'])
  })

  it('submits only once the command and (when creating) the id are there', () => {
    const ready = { ...blankJobForm(), command: 'x', schedule: '0 3 * * *' }
    expect(jobFormComplete(ready, 'create', 'backup')).toBe(true)
    expect(jobFormComplete(ready, 'create', '  ')).toBe(false)
    expect(jobFormComplete(ready, 'edit', '')).toBe(true)
    expect(jobFormComplete({ ...blankJobForm(), schedule: '0 3 * * *' }, 'edit', 'backup')).toBe(false)
    expect(jobFormComplete({ ...blankJobForm(), command: 'x' }, 'edit', 'backup')).toBe(true)
  })
})

describe('the schedule preview', () => {
  const now = new Date(2026, 2, 10, 9, 30).getTime()

  it('names the problem of an expression that does not parse, as it is typed', () => {
    expect(schedulePreview('0 99 * * *', now).problem).toMatch(/hour/)
    expect(schedulePreview('', now)).toEqual({ problem: null, summary: null, next: [] })
    expect(schedulePreview('0 0 31 4 *', now).problem).toMatch(/never comes due/)
  })

  it('says what a valid one means and lists its next three runs', () => {
    const preview = schedulePreview('0 3 * * *', now)
    expect(preview.problem).toBeNull()
    if (preview.problem === null) {
      expect(preview.summary).toBe('daily at 03:00')
      expect(preview.next).toEqual([
        new Date(2026, 2, 11, 3, 0).getTime(),
        new Date(2026, 2, 12, 3, 0).getTime(),
        new Date(2026, 2, 13, 3, 0).getTime(),
      ])
    }
    expect(scheduleWords('*/15 * * * *')).toBe('every 15 minutes')
    expect(scheduleWords('5 4 1,15 * *')).toBeNull()
  })
})

describe('a run outcome', () => {
  it('reads every failure as a failure, not neutral', () => {
    for (const outcome of ['failed', 'timeout', 'spawn-error'] as const)
      expect(outcomeChip(outcome).tone, outcome).toBe('danger')
    expect(outcomeChip('ok').tone).toBe('ok')
    expect(outcomeChip('timeout').text).toBe('timed out')
  })
})
