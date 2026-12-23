import type { BackupCopy } from '@shared/contracts'
import { t } from '@/i18n'
import { formatDateTime } from '@/lib/format'

function statusText(status: BackupCopy['status']): string {
  switch (status) {
    case 'running': return t('settings.offsite.running')
    case 'copied': return t('settings.offsite.copied')
    case 'verified': return t('settings.offsite.verified')
    case 'refused': return t('settings.offsite.refused')
    case 'skipped': return t('settings.offsite.skipped')
    default: return t('settings.offsite.failed')
  }
}

/** How one archive's off-site copy went, when, and why it did not work. The reason is the panel's own words. */
export function copyStatusLine(copy: BackupCopy): string {
  return [statusText(copy.status), formatDateTime(copy.at), copy.reason].filter(part => part !== undefined).join(' · ')
}
