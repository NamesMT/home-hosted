/**
 * `--set key=value`, `--unset key` and `--patch <file|->`: every field a schema has, from the CLI.
 *
 * The result is the same patch the API takes, validated by the same schema. Keys are dotted paths into
 * the entry (`health.http.path`, `env.NODE_ENV`). A value that reads as JSON (a number,
 * `true`/`false`/`null`, an array, an object, a quoted string) is parsed; anything else is a string. A
 * JSON-looking value where the schema wants a string (`env.PORT=8080`) is retried as the string typed.
 */
import type { type } from 'arktype'
import fs from 'node:fs'
import { errorMessage } from '#src/shared/error-message'
import { splitStepLine } from '#src/shared/step-line'

export interface PatchFlags {
  /** Every `--set` value, in order. */
  set: string[]
  /** Every `--unset` key. */
  unset: string[]
  /** `--patch`: a JSON file, or `-` for stdin. */
  patch?: string
  /** Every `--deploy-step`: one command line per step, together the whole `deploy.steps`. */
  deploySteps?: string[]
}

/** The value of each occurrence of a repeatable flag (`--set a=1 --set=b=2`), from raw argv words. */
export function repeatedFlag(words: readonly string[], name: string): string[] {
  const values: string[] = []
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!
    if (word === '--')
      break
    if (word === `--${name}`) {
      // A flag that ends the line is an empty value, which its reader refuses, not one to skip silently.
      const value = words[index + 1]
      values.push(value === undefined || value === '--' ? '' : value)
      index += 1
    }
    else if (word.startsWith(`--${name}=`)) {
      values.push(word.slice(name.length + 3))
    }
  }
  return values
}

const KEY = /^[A-Z_][\w-]*(?:\.[A-Z_][\w-]*)*$/i
/** Words that name an object's machinery, never a field: writing through them reaches the prototype. */
const RESERVED = new Set(['__proto__', 'prototype', 'constructor'])

/** Why a key cannot be used, or null when it can. */
function badKey(key: string, flag: string): string | null {
  if (!KEY.test(key))
    return `${flag} needs a dotted key, e.g. port, env.NODE_ENV or health.http.path (got "${key}")`
  if (key.split('.').some(part => RESERVED.has(part)))
    return `${flag} ${key}: "${key.split('.').find(part => RESERVED.has(part))}" is not a field`
  return null
}

/** A typed value: JSON when it reads as JSON, the text otherwise. */
export function parseValue(raw: string): unknown {
  const text = raw.trim()
  if (/^(?:-?\d+(?:\.\d+)?|true|false|null)$/.test(text) || /^[[{"]/.test(text)) {
    try {
      return JSON.parse(text)
    }
    catch {
      return raw
    }
  }
  return raw
}

function setPath(target: Record<string, unknown>, key: string, value: unknown): string | null {
  const parts = key.split('.')
  let node = target
  for (const part of parts.slice(0, -1)) {
    const next = node[part]
    if (next === undefined || next === null) {
      node[part] = {}
    }
    else if (typeof next !== 'object' || Array.isArray(next)) {
      return `cannot set "${key}": "${part}" is already a value, not a group`
    }
    node = node[part] as Record<string, unknown>
  }
  node[parts.at(-1)!] = value
  return null
}

/** What only a shell acts on. A step has none, so passing one on would hand it over as a plain argument. */
const SHELL_WORD = /^(?:&&?|\|\|?|;|\d*[<>].*|&>.*)$|;$/

/** One `--deploy-step` as a step, or why it cannot be one. */
export function parseDeployStep(line: string): { command: string, args: string[] } | { error: string } {
  const problem = (why: string): { error: string } => ({ error: `--deploy-step ${JSON.stringify(line)}: ${why}` })
  const words = splitStepLine(line)
  if (!Array.isArray(words))
    return problem(words.error)
  const [command, ...args] = words
  if (command === undefined || command.text.trim().length === 0)
    return problem('it needs a command, e.g. --deploy-step "pnpm build"')
  const operator = words.find(word => !word.quoted && SHELL_WORD.test(word.text))
  if (operator !== undefined)
    return problem(`no shell runs a step, so "${operator.text}" would be an argument — give each command its own --deploy-step, or quote it`)
  if (!command.quoted && /^[A-Z_]\w*=/i.test(command.text))
    return problem(`no shell runs a step, so "${command.text}" is not a variable — set it in the server's env`)
  return { command: command.text, args: args.map(word => word.text) }
}

export interface BuiltPatch {
  patch: Record<string, unknown>
  /** Keys set from a JSON-looking value, and the text it was typed as. */
  typed: Map<string, string>
}

export interface BuildOptions {
  /** Reads `--patch`'s source; stdin for `-`. */
  read?: (source: string) => string
  /** What the patch starts from: `add` builds a whole entry over its flags. */
  base?: Record<string, unknown>
  /**
   * The entry as it stands, so a key inside a field the API replaces whole keeps its siblings. `null`
   * means it cannot be known (a broken job): a dotted key into such a field is then refused, since
   * sending the field without its siblings would drop them.
   */
  current?: Record<string, unknown> | null
  /** Groups the API merges key by key (`restart`, `health`, `stop`), where `null` clears one key. */
  mergeKeys?: ReadonlySet<string>
}

/**
 * The patch these flags describe, before validation.
 *
 * A dotted key into a field the API replaces whole (`env`, `dataEnvs`, …) starts from that field's
 * current value: `--set env.PORT=8080` changes one variable, not every other one with it, and
 * `--unset env.DEBUG` drops that one key. Inside a merged group a key is sent alone, and `--unset`
 * sends `null`, which is how the API clears it.
 */
export function buildPatch(flags: PatchFlags, options: BuildOptions = {}): BuiltPatch | { error: string } {
  const read = options.read ?? ((source: string) => fs.readFileSync(source === '-' ? 0 : source, 'utf8'))
  const mergeKeys = options.mergeKeys ?? new Set<string>()
  let patch: Record<string, unknown> = structuredClone(options.base ?? {})
  if (flags.patch !== undefined) {
    let parsed: unknown
    try {
      parsed = JSON.parse(read(flags.patch))
    }
    catch (error) {
      return { error: `--patch ${flags.patch}: ${errorMessage(error)}` }
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      return { error: `--patch ${flags.patch} must hold a JSON object` }
    const reserved = Object.keys(parsed).find(key => RESERVED.has(key))
    if (reserved !== undefined)
      return { error: `--patch ${flags.patch}: "${reserved}" is not a field` }
    patch = { ...patch, ...(parsed as Record<string, unknown>) }
  }
  if (flags.deploySteps !== undefined && flags.deploySteps.length > 0) {
    // Before `--set`, so `deploy.restart` and `deploy.secretEnv` still combine with it.
    const given = patch.deploy as { steps?: unknown } | null | undefined
    const keys = [...flags.set.map(entry => entry.split('=')[0]!), ...flags.unset]
    if ((given !== undefined && given?.steps !== undefined) || keys.some(key => /^deploy(?:\.steps(?:\..*)?)?$/.test(key)))
      return { error: '--deploy-step is the whole list of steps — give them there or in --set/--patch, not both' }
    const steps = []
    for (const line of flags.deploySteps) {
      const step = parseDeployStep(line)
      if ('error' in step)
        return step
      steps.push(step)
    }
    patch.deploy = { ...structuredClone((given ?? options.current?.deploy ?? {}) as object), steps }
  }
  /** Seed a replaced-whole field from its current value before writing inside it. */
  const seed = (key: string): string | null => {
    const top = key.split('.')[0]!
    if (!key.includes('.') || patch[top] !== undefined)
      return null
    if (options.current === null && !mergeKeys.has(top))
      return `cannot change "${key}" alone: the current "${top}" cannot be read, so set it whole (--set '${top}={…}' or --patch)`
    const now = options.current?.[top]
    if (now === undefined || now === null)
      return null
    if (typeof now !== 'object' || Array.isArray(now))
      return `cannot set "${key}": "${top}" is ${Array.isArray(now) ? 'a list' : 'a value'}, not a group — set it whole (${top}=…)`
    if (!mergeKeys.has(top))
      patch[top] = structuredClone(now)
    return null
  }
  const typed = new Map<string, string>()
  for (const entry of flags.set) {
    const at = entry.indexOf('=')
    const key = at === -1 ? entry : entry.slice(0, at)
    if (at === -1)
      return { error: `--set needs key=value, e.g. port=8080 or env.NODE_ENV=production (got "${entry}")` }
    const refused = badKey(key, '--set')
    if (refused !== null)
      return { error: refused }
    const raw = entry.slice(at + 1)
    const value = parseValue(raw)
    if (typeof value !== 'string')
      typed.set(key, raw)
    const problem = seed(key) ?? setPath(patch, key, value)
    if (problem !== null)
      return { error: problem }
  }
  for (const key of flags.unset) {
    const refused = badKey(key, '--unset')
    if (refused !== null)
      return { error: refused }
    const top = key.split('.')[0]!
    // A whole list or map is emptied rather than nulled: the schema has no `null` for it.
    if (!key.includes('.') && !mergeKeys.has(top)) {
      const now = options.current?.[top]
      if (Array.isArray(now) || (now !== null && typeof now === 'object')) {
        patch[top] = Array.isArray(now) ? [] : {}
        continue
      }
    }
    if (!key.includes('.') && mergeKeys.has(top))
      return { error: `--unset ${key}: clear its keys one by one (--unset ${key}.<key>), or set them` }
    if (key.includes('.') && !mergeKeys.has(top)) {
      const seeded = seed(key)
      if (seeded !== null)
        return { error: seeded }
      const parts = key.split('.')
      let node: unknown = patch
      for (const part of parts.slice(0, -1))
        node = node !== null && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined
      if (node === null || typeof node !== 'object' || !(parts.at(-1)! in (node as object)))
        return { error: `--unset ${key}: there is no such key to clear` }
      // Left out, the panel keeps the stored list (`keepDeployExtras`); an empty one clears it.
      if (key === 'deploy.secretEnv' || key === 'deploy.undo')
        patch.deploy = { ...node, [parts[1]!]: [] }
      else
        delete (node as Record<string, unknown>)[parts.at(-1)!]
      continue
    }
    const problem = setPath(patch, key, null)
    if (problem !== null)
      return { error: problem }
  }
  return { patch, typed }
}

/**
 * Validate with `schema`, retrying once with the typed text for each key the schema rejected: that
 * is `env.PORT=8080` meaning the string "8080". Returns the accepted value or the schema's summary.
 */
export async function validatePatch<T>(schema: (value: unknown) => T | type.errors, built: BuiltPatch): Promise<{ value: T } | { error: string }> {
  const { type } = await import('arktype')
  const first = schema(built.patch)
  if (!(first instanceof type.errors))
    return { value: first }
  let retried = false
  for (const problem of first) {
    const key = problem.path.join('.')
    const raw = built.typed.get(key)
    // Only where the schema wanted text: a number out of range must say so, not "was a string".
    if (raw !== undefined && /\bstring\b/.test(problem.expected) && setPath(built.patch, key, raw) === null)
      retried = true
  }
  if (!retried)
    return { error: first.summary }
  const second = schema(built.patch)
  return second instanceof type.errors ? { error: second.summary } : { value: second }
}

/** Whether any of these flags was given: a command that takes them refuses to do nothing. */
export function hasPatchFlags(flags: PatchFlags): boolean {
  return flags.set.length > 0 || flags.unset.length > 0 || flags.patch !== undefined || (flags.deploySteps?.length ?? 0) > 0
}

/**
 * An entry as `key = value` lines, keyed the way `--set` takes them: a group's keys are dotted, and a
 * list or a scalar prints as JSON.
 */
export function flattenFields(value: Record<string, unknown>, prefix = ''): Array<[string, string]> {
  const rows: Array<[string, string]> = []
  for (const [key, item] of Object.entries(value)) {
    const path = prefix.length === 0 ? key : `${prefix}.${key}`
    if (item !== null && typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length > 0)
      rows.push(...flattenFields(item as Record<string, unknown>, path))
    else
      rows.push([path, typeof item === 'string' && item.length > 0 ? item : JSON.stringify(item)])
  }
  return rows
}
