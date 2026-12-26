import type { Finding } from '#src/cli/doctor/finding'
import type { JobsSnapshot } from '#src/config/jobs'
import type { DdnsConfig } from '#src/shared/contracts'
import { passed, problem, safeText, warning } from '#src/cli/doctor/finding'
import { invocation } from '#src/cli/io'
import { ddnsProvider } from '#src/providers/ddns'

/** One config file or pair, as its own store read it. */
export interface ConfigFile {
  /** The file's name for a person: `settings.json`, `workspace media`. */
  label: string
  path: string
  workspace?: string
  error: string | null
  warnings: readonly string[]
  pendingMigrations: number
}

const scoped = (workspace: string | undefined): { workspace?: string } => workspace === undefined ? {} : { workspace }

export function configFileFindings(files: readonly ConfigFile[]): Finding[] {
  const findings = files.flatMap((file): Finding[] => {
    const found: Finding[] = []
    // What only waits for a migration is said once, below.
    if (file.error !== null && !(file.pendingMigrations > 0 && file.error.split('; ').every(part => /needs \d+ migration/.test(part))))
      found.push(problem('config.files', `${file.label} cannot be used`, { detail: `${file.path}: ${safeText(file.error)}`, fix: `fix ${file.path}`, ...scoped(file.workspace) }))
    if (file.pendingMigrations > 0)
      found.push(problem('config.files', `${file.label} needs ${file.pendingMigrations} migration(s), and the panel will not start before them`, { detail: file.path, fix: `${invocation()} migrate`, ...scoped(file.workspace) }))
    for (const text of file.warnings)
      found.push(warning('config.files', `${file.label} has a warning`, { detail: safeText(text), fix: `edit ${file.path}`, ...scoped(file.workspace) }))
    return found
  })
  return findings.length > 0 ? findings : [passed('config.files', 'the config files read cleanly')]
}

export function jobFileFindings(workspaces: ReadonlyArray<{ id: string, path: string, jobs: JobsSnapshot }>): Finding[] {
  const findings = workspaces.flatMap(({ id, path, jobs }): Finding[] => {
    if (jobs.fileError !== null)
      return [problem('config.jobs', `the jobs of workspace ${id} cannot be read`, { detail: safeText(jobs.fileError), fix: `fix ${path}`, workspace: id })]
    return jobs.entries.flatMap(entry => entry.ok
      ? []
      : [problem('config.jobs', `job ${id}/${entry.id} cannot run`, { detail: safeText(entry.problem), fix: `${invocation()} job edit ${entry.id} --workspace ${id} --set <key>=<value>, or fix ${path}`, workspace: id })])
  })
  return findings.length > 0 ? findings : [passed('config.jobs', 'every declared job can run')]
}

/** Names in a config that this release has nothing for. */
export function unknownIdFindings(
  workspaces: ReadonlyArray<{ id: string, ddns: DdnsConfig }>,
  /** The scheduled backup's chosen ids that name nothing here. */
  backupIds: readonly string[],
): Finding[] {
  const findings: Finding[] = []
  for (const { id, ddns } of workspaces) {
    for (const account of ddns.accounts) {
      if (ddnsProvider(account.provider) === null)
        findings.push(warning('config.ids', `DDNS account "${account.id}" names a provider this release does not have`, { detail: `provider "${account.provider}"`, fix: 'pick another provider in Workspace settings → Dynamic DNS, or update home-hosted', workspace: id }))
    }
    for (const domain of ddns.domains) {
      if (!ddns.accounts.some(account => account.id === domain.account))
        findings.push(warning('config.ids', `DDNS host ${domain.host} names an account that does not exist`, { detail: `account "${domain.account}"`, fix: 'pick an account for it in Workspace settings → Dynamic DNS', workspace: id }))
    }
  }
  if (backupIds.length > 0)
    findings.push(warning('config.ids', 'the scheduled backup names items that do not exist', { detail: backupIds.join(', '), fix: 'choose what it includes again in Global settings → Backups' }))
  return findings.length > 0 ? findings : [passed('config.ids', 'no unknown provider, account or backup item')]
}
