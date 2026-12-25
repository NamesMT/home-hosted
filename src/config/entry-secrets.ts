import type { JobStore } from '#src/config/jobs'
import type { SecretsStore } from '#src/config/secrets'
import type { WorkspaceStore } from '#src/config/store'
import { DetailedError } from '@namesmt/utils'

/** Writing one server's or job's secret values, the same way for `/api`, `/_hh` and the CLI with no panel. */

export interface SecretValuesPatch {
  set?: Record<string, string>
  unset?: string[]
  /** Adds the names in `set` the entry does not declare yet, in the same step as their values. */
  declare?: boolean
}

interface SecretEntry {
  owner: 'server' | 'job'
  /** The entry's `secretEnv` as it stands now. */
  declared: () => readonly string[]
  redeclare: (secretEnv: string[]) => void
  stored: () => Record<string, string>
  store: (values: Record<string, string>) => void
  forget: (names: string[]) => void
}

export function serverSecretEntry(store: Pick<WorkspaceStore, 'getServer' | 'updateServer'>, secrets: SecretsStore, id: string): SecretEntry {
  return {
    owner: 'server',
    declared: () => store.getServer(id)?.secretEnv ?? [],
    redeclare: secretEnv => store.updateServer(id, { secretEnv }),
    stored: () => secrets.serverEnv(id),
    store: values => secrets.setServerEnv(id, values),
    forget: names => secrets.unsetServerEnv(id, names),
  }
}

interface Jobs {
  get: JobStore['get']
  update: (id: string, patch: Record<string, unknown>) => unknown
}

export function jobSecretEntry(jobs: Jobs, secrets: SecretsStore, id: string): SecretEntry {
  return {
    owner: 'job',
    declared: () => jobs.get(id)?.secretEnv ?? [],
    redeclare: secretEnv => jobs.update(id, { secretEnv }),
    stored: () => secrets.jobEnv(id),
    store: values => secrets.setJobEnv(id, values),
    forget: names => secrets.unsetJobEnv(id, names),
  }
}

/** Refuses names the entry's `secretEnv` does not list: declaring is the consent. */
function requireDeclared(names: string[], { owner, declared }: SecretEntry): void {
  const undeclared = names.filter(name => !declared().includes(name))
  if (undeclared.length === 0)
    return
  const one = undeclared.length === 1
  throw new DetailedError(
    `${undeclared.map(name => `"${name}"`).join(', ')} ${one ? 'is' : 'are'} not declared in this ${owner}'s secretEnv — add ${one ? 'the name' : 'the names'} to the ${owner === 'job' ? 'job' : 'entry'} first`,
    { statusCode: 400, code: 'INVALID_INPUT', detail: [{ path: 'set', message: `declare ${undeclared.join(', ')} in secretEnv` }] },
  )
}

/**
 * A name the entry does not declare is refused, so a stale value from a former entry of the same id
 * never reaches a child. `set` merges over what is stored, so `unset` and `set` in one call is a replace.
 * Synchronous, so no other request's names or values fall between the read and the write.
 */
export function writeEntrySecrets(entry: SecretEntry, { set = {}, unset = [], declare = false }: SecretValuesPatch): void {
  const names = Object.keys(set)
  const added = declare ? names.filter(name => !entry.declared().includes(name)) : []
  if (added.length > 0)
    entry.redeclare([...entry.declared(), ...added])
  try {
    requireDeclared(names, entry)
    if (unset.length > 0)
      entry.forget(unset)
    if (names.length > 0)
      entry.store({ ...entry.stored(), ...set })
  }
  catch (error) {
    // A name with no value would read as declared and forgotten.
    if (added.length > 0)
      entry.redeclare(entry.declared().filter(name => !added.includes(name)))
    throw error
  }
}
