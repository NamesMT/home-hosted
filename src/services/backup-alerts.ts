import type { ScheduleReporter } from '#src/services/backups/schedule'
import type { StandingAlertsOptions } from '#src/services/standing-alerts'
import { reasonLine, StandingAlerts } from '#src/services/standing-alerts'

/** One message when the scheduled backup starts failing, and one when it works again. */
export class BackupAlerts implements ScheduleReporter {
  private readonly alerts: StandingAlerts

  constructor(options: Pick<StandingAlertsOptions, 'file' | 'announce'>) {
    this.alerts = new StandingAlerts({
      ...options,
      failed: items => ({
        serverId: 'backup',
        label: 'Scheduled backup',
        reason: 'backup-failed',
        detail: [
          ...items.map(item => (item.label === 'archive' ? item.detail : `${item.label}: ${item.detail}`)),
          'Fix the cause, then press Create backup under Global settings → Backups to check it. The schedule keeps trying.',
        ].join('\n'),
      }),
      recovered: items => ({
        serverId: 'backup',
        label: 'Scheduled backup',
        reason: 'backup-recovered',
        detail: `the last pass completed: ${items.map(item => item.label).join(', ')}`,
      }),
    })
  }

  report(part: string, reason: string | null): void {
    this.alerts.set(part, reason === null ? null : { label: part, detail: reasonLine(reason) })
  }

  forget(part?: string): void {
    if (part === undefined)
      this.alerts.forgetAll()
    else
      this.alerts.forget(part)
  }

  tick(now?: number): Promise<void> {
    return this.alerts.tick(now)
  }
}
