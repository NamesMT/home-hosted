import { linesToArray } from './fields'

/**
 * Spotting a secret typed into plain `env`, by its name alone: the config file, its backups, the API
 * and both UIs show `env` as it is. A warning only — nothing refuses such an entry, and no caller
 * repeats the value.
 */

/** The name has to end in the word, so `*_TOKEN_URL`, `*_PASSWORD_FILE` and `MAX_TOKENS` pass. */
const SECRET_NAME = /(?:^|_)(?:TOKEN|PASSWORD|PASSWD|PASS|PASSPHRASE|SECRET|API_?KEY|(?:PRIVATE|SECRET|ACCESS|ENCRYPTION)_KEY|SECRET_KEY_BASE)$|_PWD$|^PGPASSWORD$/i
/** Meant to be seen: `NEXT_PUBLIC_API_KEY`, `STRIPE_PUBLISHABLE_API_KEY`. */
const PUBLIC_NAME = /(?:^|_)(?:PUBLIC|PUBLISHABLE)(?:_|$)/i
/** Holds no secret: nothing, a switch (`REQUIRE_PASSWORD=true`), a mounted secret's path, or only a `${VAR}` reference. */
const HARMLESS_VALUE = /^(?:true|false|yes|no|on|off|0|1|\$\{\w+\}|\/run\/secrets\/[\w./-]+)?$/i

/** The names in `env` that look like secrets, in order. A value that is not text (a cleared key) is skipped. */
export function secretLookingEnv(env: Record<string, unknown>): string[] {
  return Object.entries(env)
    .filter(([name, value]) => typeof value === 'string' && !HARMLESS_VALUE.test(value.trim()) && SECRET_NAME.test(name) && !PUBLIC_NAME.test(name))
    .map(([name]) => name)
}

/** What the CLI and the MCP tools say about those names. The UIs carry their own copy. */
export function envSecretWarning(names: readonly string[]): string {
  const one = names.length === 1
  return `${names.join(', ')} ${one ? 'looks like a secret' : 'look like secrets'} but ${one ? 'is' : 'are'} in plain env, which the config file, backups and the API show as is. Declare the ${one ? 'name' : 'names'} in secretEnv, remove ${one ? 'it' : 'them'} from env and set the ${one ? 'value' : 'values'} privately.`
}

/** One variable taken out of a form's `KEY=value` box and declared in its secret-names box. */
export function moveEnvToSecret(form: { env: string, secretEnv: string }, name: string): { env: string, secretEnv: string, value: string } {
  let value = ''
  const kept = form.env.split('\n').filter((line) => {
    const at = line.indexOf('=')
    if (at === -1 || line.slice(0, at).trim() !== name)
      return true
    // The last one wins, as it does when the box is read.
    value = line.slice(at + 1).trim()
    return false
  })
  return { env: kept.join('\n'), secretEnv: [...new Set([...linesToArray(form.secretEnv), name])].join('\n'), value }
}
