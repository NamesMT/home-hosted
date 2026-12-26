/** Whether backups are being taken. No stored failure reason is printed: it can quote a command's output. */
import type { Finding } from '#src/cli/doctor/finding'
import { passed, problem, unchecked, warning } from '#src/cli/doctor/finding'
import { invocation } from '#src/cli/io'
import { formatDateTimeIso, formatDuration } from '#src/shared/ui-format'

export interface BackupFacts {
  enabled: boolean
  /** 0: no schedule. */
  intervalMs: number
  /** The newest archive home-hosted wrote, scheduled or not. */
  newestAt: number | null
  now: number
  /** The running panel's memory of its schedule; `undefined` when there is no panel to ask. */
  scheduleFailedAt: number | null | undefined
  offsiteEnabled: boolean
  /** The newest off-site copy that did not get there. */
  offsiteFailed: string | null
}

export function backupFindings(facts: BackupFacts): Finding[] {
  if (!facts.enabled)
    return [warning('backups.state', 'backups are switched off', { fix: 'switch them on in Global settings → Backups' })]

  const create = `${invocation()} backup create --all --confirm`
  const findings: Finding[] = []
  const scheduled = facts.intervalMs > 0
  if (facts.newestAt === null) {
    findings.push(warning('backups.state', 'there is no backup archive yet', { fix: `${create}, and set a schedule in Global settings → Backups` }))
  }
  else if (scheduled && facts.now - facts.newestAt > 2 * facts.intervalMs) {
    findings.push(warning('backups.state', 'the newest backup is older than two schedule intervals', {
      detail: `${formatDuration(facts.now - facts.newestAt)} old; scheduled every ${formatDuration(facts.intervalMs)}`,
      fix: `${create}; a schedule runs only while the panel does (${invocation()} status)`,
    }))
  }
  else {
    findings.push(passed('backups.state', `the newest backup is ${formatDuration(facts.now - facts.newestAt)} old`))
  }

  if (scheduled) {
    if (facts.scheduleFailedAt === undefined)
      findings.push(unchecked('backups.schedule', 'the last scheduled backup', { detail: 'only the running panel remembers how it ended' }))
    else if (facts.scheduleFailedAt === null)
      findings.push(passed('backups.schedule', 'the last scheduled backup did not fail'))
    else
      findings.push(problem('backups.schedule', 'the last scheduled backup failed', { detail: formatDateTimeIso(facts.scheduleFailedAt), fix: `Global settings → Backups says why; then ${create}` }))
  }

  if (facts.offsiteEnabled) {
    findings.push(facts.offsiteFailed === null
      ? passed('backups.offsite', 'no off-site copy is failing')
      : problem('backups.offsite', `${facts.offsiteFailed} was not copied off this machine`, { fix: `\`${invocation()} backup list\` says why; then ${invocation()} backup copy ${facts.offsiteFailed}` }))
  }
  return findings
}
