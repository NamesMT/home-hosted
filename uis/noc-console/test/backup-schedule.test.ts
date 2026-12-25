import type { BackupScheduleConfig, BackupScope } from '@shared/contracts'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { describeScope, schedulePatch } from '../src/lib/backupSelection'

/** The source assertions at the end catch the view growing its own copy back, which the module tests cannot. */

const VIEW = readFileSync(new URL('../src/views/GlobalSettingsView.vue', import.meta.url), 'utf8')
const BACKUPS = readFileSync(new URL('../src/components/BackupSettings.vue', import.meta.url), 'utf8')
const PATCH_POLICY = readFileSync(new URL('../src/lib/settingsPatch.ts', import.meta.url), 'utf8')

function stored(overrides: Partial<BackupScheduleConfig> = {}): BackupScheduleConfig {
  return { intervalMs: 3_600_000, keep: 7, ...overrides }
}

describe('the scope summary', () => {
  it('says the whole default scope when none is stored', () => {
    expect(describeScope(null)).toBe('everything (the default scope)')
  })

  it('reads each mode as the CLI spells it, with its count', () => {
    expect(describeScope({ mode: 'only', ids: ['global:settings'] })).toBe('only 1 item selected')
    expect(describeScope({ mode: 'only', ids: ['global:settings', 'global:tls'] })).toBe('only 2 items selected')
    expect(describeScope({ mode: 'except', ids: ['global:secrets'] })).toBe('everything except 1 item')
    expect(describeScope({ mode: 'except', ids: ['global:secrets', 'global:tls'] })).toBe('everything except 2 items')
  })
})

describe('the schedule in a settings patch', () => {
  const storedScope: BackupScope = { mode: 'except', ids: ['global:secrets'] }

  it('sends nothing when the schedule was not touched', () => {
    // The patch merges by key, so re-sending an unedited group would rewrite it; all-ticked is `null` on both sides.
    expect(schedulePatch(stored({ scope: storedScope }), { enabled: true, hours: 1, keep: 7, scope: storedScope })).toEqual({})
    expect(schedulePatch(stored(), { enabled: true, hours: 1, keep: 7, scope: null })).toEqual({})
  })

  it('keeps a panel that predates the schedule reading as "off"', () => {
    expect(schedulePatch(undefined, { enabled: false, hours: 1, keep: 7, scope: null })).toEqual({})
  })

  it('sends the scope when the person chose a different one', () => {
    expect(schedulePatch(stored({ scope: storedScope }), { enabled: true, hours: 1, keep: 7, scope: { mode: 'only', ids: ['global:secrets'] } }))
      .toEqual({ scope: { mode: 'only', ids: ['global:secrets'] } })
    expect(schedulePatch(stored(), { enabled: true, hours: 1, keep: 7, scope: { mode: 'only', ids: ['global:settings'] } }))
      .toEqual({ scope: { mode: 'only', ids: ['global:settings'] } })
  })

  it('clears the scope with an explicit null, never by leaving the key out', () => {
    // An absent key means "keep what is stored", so `null` is the only way back to the default scope.
    const patch = schedulePatch(stored({ scope: storedScope }), { enabled: true, hours: 1, keep: 7, scope: null })
    expect(patch).toEqual({ scope: null })
    expect(Object.hasOwn(patch, 'scope'), 'the key has to be present').toBe(true)
  })

  it('sends the encryption switch only when it moved', () => {
    const form = { enabled: true, hours: 1, keep: 7, scope: null }
    expect(schedulePatch(stored(), { ...form, encrypt: true })).toEqual({ encrypt: true })
    expect(schedulePatch(stored({ encrypt: true }), { ...form, encrypt: true })).toEqual({})
    expect(schedulePatch(stored({ encrypt: true }), { ...form, encrypt: false })).toEqual({ encrypt: false })
  })

  it('ignores the order the panel wrote the ids in', () => {
    // The panel chooses the order it writes them in; a different one is not an edit.
    const scope: BackupScope = { mode: 'except', ids: ['a', 'b'] }
    expect(schedulePatch(stored({ scope }), { enabled: true, hours: 1, keep: 7, scope: { mode: 'except', ids: ['b', 'a'] } })).toEqual({})
  })

  it('does not rewrite a non-whole-hour interval on an unrelated save', () => {
    // 90 minutes displays as "2 h"; comparing rounded hours would resend the interval as 2 h.
    const policy = stored({ intervalMs: 5_400_000 })
    expect(schedulePatch(policy, { enabled: true, hours: 2, keep: 3, scope: null })).toEqual({ keep: 3 })
  })

  it('sends the interval when, and only when, it was edited', () => {
    const policy = stored({ intervalMs: 5_400_000 })
    expect(schedulePatch(policy, { enabled: true, hours: 6, keep: 7, scope: null })).toEqual({ intervalMs: 21_600_000 })
    expect(schedulePatch(policy, { enabled: false, hours: 2, keep: 7, scope: null })).toEqual({ intervalMs: 0 })
    expect(schedulePatch(stored({ intervalMs: 0 }), { enabled: true, hours: 2, keep: 7, scope: null })).toEqual({ intervalMs: 7_200_000 })
  })
})

describe('the page keeps using them', () => {
  it('reads both from the module instead of re-inlining them', () => {
    expect(BACKUPS, 'the summary must come from the module').toContain('describeScope(')
    // The schedule patch lives in `@/lib/settingsPatch`: assert that module calls it and the view reaches it.
    expect(PATCH_POLICY, 'the schedule patch must be called').toContain('schedulePatch(')
    expect(VIEW, 'the view must go through the extracted policy').toContain('buildGlobalPatch')
    expect(BACKUPS).not.toContain('everything (the default scope)')
    expect(VIEW + BACKUPS, 'the view must not compare scopes itself').not.toMatch(/sameScope\(/)
    expect(PATCH_POLICY, 'the policy must not compare scopes itself either').not.toMatch(/sameScope\(/)
  })
})
