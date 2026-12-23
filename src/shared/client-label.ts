/**
 * The label a caller gives itself (`claude-code`, `dsh`), sent in this header or taken from the CLI's
 * environment. Anyone can send any label: it says what a caller claims to be, and never decides
 * what it may do. Only an account id is proven.
 */
export const CLIENT_HEADER = 'x-home-hosted-client'

const LABEL = /^[a-z0-9][a-z0-9._-]{0,31}$/
/** An account secret (`hh_…`) fits the pattern above; a caller that mixes the two up must not have it stored. */
const CREDENTIAL_SHAPED = /hh_[\w-]{8,}/i

/** The label in a stored form, or `undefined` for anything that is not one. */
export function clientLabel(value: unknown): string | undefined {
  if (typeof value !== 'string')
    return undefined
  const label = value.trim().toLowerCase().replace(/ +/g, '-')
  return LABEL.test(label) && !CREDENTIAL_SHAPED.test(label) ? label : undefined
}

/**
 * The label for a CLI run: `HHOSTED_CLIENT`, else what an agent's shell already sets. `AI_AGENT` is
 * `name_version_role`; only the name is kept.
 */
export function clientLabelFromEnv(env: Record<string, string | undefined>): string | undefined {
  if (env.HHOSTED_CLIENT !== undefined && env.HHOSTED_CLIENT.length > 0)
    return clientLabel(env.HHOSTED_CLIENT)
  return clientLabel(env.AI_AGENT?.split(/[_/@]/)[0]) ?? (env.CLAUDECODE === '1' ? 'claude-code' : undefined)
}
