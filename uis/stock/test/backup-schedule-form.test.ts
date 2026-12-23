import type { BackupScope, BackupsView } from '@shared/contracts'
import { describe, expect, it } from 'vitest'
import { backupsBaseline, backupsPatch } from '../src/components/settings/settingsForm'

/** The form shows hours while the file stores ms, so an untouched field must not be sent. */
function view(schedule?: { intervalMs: number, keep: number, scope?: BackupScope }): BackupsView {
  return ({
    enabled: true,
    dir: '/srv/.backups',
    keep: 5,
    ...(schedule === undefined ? {} : { schedule }),
    includePaths: [],
    entries: [],
    files: [],
  }) as BackupsView
}

describe('the backup schedule form', () => {
  it('reads an older panel as "off", with the schema default retention', () => {
    const baseline = backupsBaseline(view())
    expect(baseline.scheduleEnabled).toBe(false)
    expect(baseline.scheduleHours).toBe(1)
    expect(baseline.scheduleKeep).toBe(7)
    expect(backupsPatch(view(), baseline)).toEqual({})
  })

  it('does not rewrite a non-whole-hour interval on an unrelated save', () => {
    // 90 minutes: the field shows "2 h", so sending it back would silently become 2 hours.
    const policy = view({ intervalMs: 5_400_000, keep: 7 })
    const baseline = backupsBaseline(policy)
    expect(baseline.scheduleHours, 'rounded for display').toBe(2)

    expect(backupsPatch(policy, baseline)).toEqual({})

    const patch = backupsPatch(policy, { ...baseline, scheduleKeep: 3 })
    expect(patch).toEqual({ schedule: { keep: 3 } })
    expect(JSON.stringify(patch), 'the interval is left alone').not.toContain('intervalMs')
  })

  it('sends the scope only when the dialog changed it, and null clears it', () => {
    const off = view({ intervalMs: 3_600_000, keep: 7 })
    const baseline = backupsBaseline(off)
    expect(baseline.scheduleScope, 'a schedule with no scope is the whole default').toBeNull()
    expect(backupsPatch(off, baseline)).toEqual({})

    // The same ids in another order is not an edit: the panel chooses the order it writes them in.
    const custom = view({ intervalMs: 3_600_000, keep: 7, scope: { mode: 'except', ids: ['a', 'b'] } })
    const customBaseline = backupsBaseline(custom)
    expect(backupsPatch(custom, { ...customBaseline, scheduleScope: { mode: 'except', ids: ['b', 'a'] } })).toEqual({})

    expect(backupsPatch(custom, { ...customBaseline, scheduleScope: { mode: 'only', ids: ['global:settings'] } }))
      .toEqual({ schedule: { scope: { mode: 'only', ids: ['global:settings'] } } })
    expect(backupsPatch(custom, { ...customBaseline, scheduleScope: null })).toEqual({ schedule: { scope: null } })
  })

  it('sends the encryption switch only when it moved', () => {
    const plain = view({ intervalMs: 3_600_000, keep: 7 })
    const baseline = backupsBaseline(plain)
    expect(baseline.scheduleEncrypt).toBe(false)
    expect(backupsPatch(plain, { ...baseline, scheduleEncrypt: true })).toEqual({ schedule: { encrypt: true } })
  })

  it('keeps a scope an older panel never sent out of the patch', () => {
    const older = view({ intervalMs: 3_600_000, keep: 7 })
    expect(backupsBaseline(older).scheduleScope).toBeNull()
    expect(backupsPatch(older, backupsBaseline(older))).toEqual({})
  })

  it('sends the interval when, and only when, it was edited', () => {
    const policy = view({ intervalMs: 5_400_000, keep: 7 })
    const baseline = backupsBaseline(policy)
    expect(backupsPatch(policy, { ...baseline, scheduleHours: 6 })).toEqual({ schedule: { intervalMs: 21_600_000 } })
    expect(backupsPatch(policy, { ...baseline, scheduleEnabled: false })).toEqual({ schedule: { intervalMs: 0 } })
  })
})
