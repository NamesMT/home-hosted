import type { BackupFacts } from '#src/cli/doctor/backups'
import { describe, expect, it } from 'vitest'
import { backupFindings } from '#src/cli/doctor/backups'

const HOUR = 3_600_000
const facts = (over: Partial<BackupFacts> = {}): BackupFacts => ({ enabled: true, intervalMs: HOUR, newestAt: 10 * HOUR, now: 11 * HOUR, scheduleFailedAt: null, offsiteEnabled: false, offsiteFailed: null, ...over })
const answers = (over: Partial<BackupFacts>): string[] => backupFindings(facts(over)).map(entry => `${entry.id}:${entry.status}`)

describe('the backup check', () => {
  it('passes a recent archive', () => {
    expect(answers({})).toEqual(['backups.state:ok', 'backups.schedule:ok'])
  })

  it('warns when backups are off or there is no archive', () => {
    expect(answers({ enabled: false })).toEqual(['backups.state:warning'])
    expect(answers({ newestAt: null, intervalMs: 0 })).toEqual(['backups.state:warning'])
  })

  it('warns only past twice the schedule interval, and never without a schedule', () => {
    expect(answers({ now: 12 * HOUR })[0]).toBe('backups.state:ok')
    expect(answers({ now: 12 * HOUR + 1 })[0]).toBe('backups.state:warning')
    expect(answers({ now: 1000 * HOUR, intervalMs: 0 })).toEqual(['backups.state:ok'])
  })

  it('reports a failed scheduled run and a failed off-site copy', () => {
    expect(answers({ scheduleFailedAt: HOUR, offsiteEnabled: true, offsiteFailed: 'auto-1.zip' })).toEqual(['backups.state:ok', 'backups.schedule:problem', 'backups.offsite:problem'])
    expect(backupFindings(facts({ offsiteEnabled: true, offsiteFailed: 'auto-1.zip' }))[2]!.fix).toContain('backup copy auto-1.zip')
  })

  it('cannot tell how the schedule went with no panel', () => {
    expect(answers({ scheduleFailedAt: undefined })[1]).toBe('backups.schedule:unchecked')
  })
})
