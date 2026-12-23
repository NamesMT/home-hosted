import type { BackupService } from '#src/services/backups'
import type { BackupCopy } from '#src/shared/contracts'
import process from 'node:process'
import { dim, fail, green, invocation, paint, printJson } from '#src/cli/io'
import { answered, panelApi } from '#src/cli/panel-api'
import { formatDateTimeIso } from '#src/shared/ui-format'

/** `backup copy` and `backup password`, and how `list` and `create` tell a copy's result. */

/** One line under an archive: how its off-site copy went, when, and why it did not work. */
export function copyLine(copy: BackupCopy | undefined): string | null {
  if (copy === undefined)
    return null
  const when = dim(formatDateTimeIso(copy.at))
  const why = copy.reason === undefined ? '' : ` — ${copy.reason}`
  switch (copy.status) {
    case 'running': return `off-site copy: running since ${when}`
    case 'copied': return `off-site copy: ${green('copied')} ${when}`
    case 'verified': return `off-site copy: ${green('copied and verified')} ${when}`
    case 'skipped': return `off-site copy: skipped ${when}${why}`
    case 'refused': return `off-site copy: ${paint('31', 'refused')} ${when}${why}`
    default: return `off-site copy: ${paint('31', 'failed')} ${when}${why}`
  }
}

/**
 * With no panel to finish a copy, this process does. The copy runs in its own process group, so
 * Ctrl-C has to be passed on, or it goes on alone. `meanwhile` runs with that already in place.
 */
export async function finishCopies(service: BackupService, meanwhile?: () => Promise<void>): Promise<void> {
  const stop = (signal: NodeJS.Signals): void => {
    process.exitCode = signal === 'SIGINT' ? 130 : 143
    service.dispose()
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const signal of signals)
    process.once(signal, stop)
  await meanwhile?.()
  await service.copiesIdle()
  for (const signal of signals)
    process.removeListener(signal, stop)
}

/** Sends one archive off the machine again. A running panel does it in the background; without one, this waits. */
export async function runBackupCopy(name: string, json: boolean): Promise<void> {
  const answer = await panelApi('POST', `/api/backups/${encodeURIComponent(name)}/copy`)
  if (answer !== null) {
    answered(answer)
    if (json)
      printJson({ action: 'copy', name, started: true })
    else
      process.stdout.write(`${green('copying')} ${name} — \`${invocation()} backup list\` says how it went\n`)
    return
  }

  const { service } = (await import('#src/cli/backup-offline')).createOfflineBackup()
  const problem = await service.copyNow(name)
  if (problem !== null)
    fail(problem.message)
  await finishCopies(service, async () => {
    await (await import('#src/cli/audit')).auditCli('backup copy', { id: name })
  })
  const copy = service.list().find(file => file.name === name)?.copy
  if (json)
    printJson({ action: 'copy', name, ...(copy === undefined ? {} : { copy }) })
  else
    process.stdout.write(`${copyLine(copy) ?? 'nothing was copied'}\n`)
  if (copy?.status !== 'copied' && copy?.status !== 'verified')
    process.exitCode ??= 1
}

/** Stores the password automatic backups are encrypted with, or forgets it with `null`. */
export async function runBackupPassword(password: string | null, json: boolean): Promise<void> {
  const answer = password === null
    ? await panelApi('DELETE', '/api/settings/backup-password')
    : await panelApi('PUT', '/api/settings/backup-password', { body: { password } })
  if (answer !== null)
    answered(answer)
  else
    await storeOffline(password)

  if (json)
    printJson({ action: 'password', set: password !== null })
  else if (password === null)
    process.stdout.write(`${green('forgotten')} — archives already encrypted still open with it\n`)
  else
    process.stdout.write(`${green('stored')} — keep a copy somewhere other than this machine; it is never shown again\n`)
}

async function storeOffline(password: string | null): Promise<void> {
  const [{ SecretsStore }, { GlobalSettingsStore }, { globalSecretsPath, globalSettingsPath }] = await Promise.all([
    import('#src/config/secrets'),
    import('#src/config/settings'),
    import('#src/helpers/paths'),
  ])
  if (password === null) {
    const settings = new GlobalSettingsStore(globalSettingsPath)
    settings.load({ write: false })
    if (settings.backups.schedule.encrypt === true)
      fail('automatic backups are encrypted with this password — switch their encryption off first')
  }
  new SecretsStore(globalSecretsPath, undefined, 'global').setBackupPassword(password)
  await (await import('#src/cli/audit')).auditCli(password === null ? 'backup password --unset' : 'backup password')
}
