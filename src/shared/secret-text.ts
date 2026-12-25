import { secretLookingEnv } from './env-secrets'

/** Hiding what looks like a secret inside free text and argument lists, by the name in front of it. A best guess. */

export const SECRET_MASK = '••••••'

/** A flag and its value (`--db-password x`, `--token=x`), an assignment (`API_KEY=x`) or a header (`X-Api-Key: x`). */
const NAMED_VALUE = /(?<![\w-])(-{1,2}[a-z][\w.-]*(?:=|\s+(?!-))|[a-z_][\w-]*(?:=|:\s+))("[^"]*"|'[^']*'|[^\s"']+)/gi
const FLAG = /^-{1,2}[a-z][\w.-]*$/i
/** Whatever follows, scheme included. */
const AUTHORIZATION = /\bauthorization:[^"']+/gi
/** `scheme://user:password@`. */
const URL_PASSWORD = /(:\/\/[^\s/:@]*:)([^\s/]+)(?=@)/g

/** `--dbPassword`, `db-password` and `X-Api-Key` read as the variable they would be. */
function looksSecret(name: string, value: string): boolean {
  const variable = name.replace(/^-+/, '').replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[.-]/g, '_')
  return secretLookingEnv({ [variable]: value.replace(/^(["'])(.*)\1$/, '$2') }).length > 0
}

export function maskSecretText(text: string): string {
  return text
    .replace(AUTHORIZATION, `Authorization: ${SECRET_MASK}`)
    .replace(URL_PASSWORD, (whole, before: string, password: string) =>
      /^\$\{\w+\}$/.test(password) ? whole : `${before}${SECRET_MASK}`)
    .replace(NAMED_VALUE, (_whole, lead: string, value: string) =>
      `${lead}${looksSecret(lead.replace(/[\s:=]+$/, ''), value) ? SECRET_MASK : maskSecretText(value)}`)
}

/** An argument list: the value of `--token` is the item after it. */
export function maskSecretArgs(args: readonly string[]): string[] {
  return args.map((arg, index) => {
    const flag = args[index - 1]
    return flag !== undefined && FLAG.test(flag) && !arg.startsWith('-') && looksSecret(flag, arg) ? SECRET_MASK : maskSecretText(arg)
  })
}
