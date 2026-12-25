import { secretLookingEnv } from './env-secrets'

/** Hiding what looks like a secret inside free text and argument lists, by the name in front of it. A best guess. */

export const SECRET_MASK = '••••••'

/** Anyone who may edit an entry chooses how long its values are, so only this much of one is read and shown. */
const MAX_CHARS = 8000

/** `scheme://token@`, with no password: long and mixed, so not somebody's name. */
const URL_TOKEN = /(:\/\/)(?=[^\s/:@]*\d)([^\s/:@]{16,})(?=@)/g

/** What comes before a value: `--db-password `, `--token=`, `API_KEY=`, `X-Api-Key: `, `"password":`. */
const NAME = /(?<![\w.-])(?:(-{1,2}[a-z][\w.-]*)(?:=|\s+(?![\s-]))|([a-z_][\w.-]*)(?:=|["']\s*:\s*|:\s+))/gi
const VALUE = /"(?:[^"\\]|\\.)*"|'[^']*'|\S+/y
/** One whole argument that is a name and its value, which then runs to the end, spaces and quotes included. */
const NAMED_ARGUMENT = /^(-{0,2}[a-z_][\w.-]*)(=|:\s)([\s\S]+)$/i
const FLAG = /^-{1,2}[a-z][\w.-]*$/i
/** After a secret-looking flag this is a value, not the next flag: one dash, and too long for a name. */
const DASHED_VALUE = /^-[^-].{11,}$/s
/** Whatever follows, scheme included. */
const AUTHORIZATION = /\bauthorization:[^"']+/gi
/** `scheme://user:password@`. */
const URL_PASSWORD = /(:\/\/[^\s/:@]*:)([^\s/]+)(?=@)/g

/** `--dbPassword`, `db-password` and `X-Api-Key` read as the variable they would be. */
function looksSecret(name: string, value: string): boolean {
  const variable = name.replace(/^-+/, '').replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[.-]/g, '_')
  return secretLookingEnv({ [variable]: value.replace(/^(["'])([\s\S]*)\1$/, '$2') }).length > 0
}

function maskNamed(text: string): string {
  let masked = ''
  let end = 0
  NAME.lastIndex = 0
  for (let match = NAME.exec(text); match !== null; match = NAME.exec(text)) {
    const from = NAME.lastIndex
    VALUE.lastIndex = from
    const value = VALUE.exec(text)?.[0]
    if (value === undefined || !looksSecret(match[1] ?? match[2]!, value))
      continue
    masked += `${text.slice(end, from)}${SECRET_MASK}`
    end = from + value.length
    NAME.lastIndex = end
  }
  return masked + text.slice(end)
}

export function maskSecretText(text: string): string {
  const long = text.length > MAX_CHARS
  // The cut can fall inside a URL's password, which is known by the `@` after it.
  const masked = maskNamed((long ? `${text.slice(0, MAX_CHARS)}@` : text)
    .replace(AUTHORIZATION, `Authorization: ${SECRET_MASK}`)
    .replace(URL_TOKEN, `$1${SECRET_MASK}`)
    .replace(URL_PASSWORD, (whole, before: string, password: string) =>
      /^\$\{\w+\}$/.test(password) ? whole : `${before}${SECRET_MASK}`))
  return long ? `${masked.replace(/@$/, '')}…` : masked
}

/** An argument list: the value of `--token` is the item after it. */
export function maskSecretArgs(args: readonly string[]): string[] {
  return args.map((arg, index) => {
    const flag = args[index - 1]
    if (flag !== undefined && FLAG.test(flag) && (!arg.startsWith('-') || DASHED_VALUE.test(arg)) && looksSecret(flag, arg))
      return SECRET_MASK
    const [, name, separator, value] = NAMED_ARGUMENT.exec(arg) ?? []
    return name !== undefined && looksSecret(name, value!) ? `${name}${separator}${SECRET_MASK}` : maskSecretText(arg)
  })
}
