import type { ArgsDef } from 'citty'
import path from 'node:path'
import process from 'node:process'
import { nearestWord } from './nearest'

/**
 * The argument work before citty: `--home`/`--project` must change the environment before any `#src`
 * module resolves a path, and the curated surface (`help`, `version`, `unknown command`) is decided.
 * Node builtins only.
 */

export interface DirFlags {
  project?: string
  home?: string
}

export interface DirFlagResult extends DirFlags {
  rest: string[]
  error?: string
}

export function extractDirFlags(argv: string[]): DirFlagResult {
  const rest: string[] = []
  let project: string | undefined
  let home: string | undefined

  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    // What follows is a server's or job's own command: its `--home` is not this CLI's.
    if (arg === '--') {
      rest.push(...argv.slice(index))
      break
    }
    const equals = arg.indexOf('=')
    const name = equals === -1 ? arg : arg.slice(0, equals)
    if (name !== '--project' && name !== '--home') {
      rest.push(arg)
      continue
    }
    const value = equals === -1 ? argv[++index] : arg.slice(equals + 1)
    if (value === undefined || value.length === 0)
      return { rest, project, home, error: `${name} needs a directory` }
    if (name === '--project')
      project = value
    else
      home = value
  }

  return { rest, project, home }
}

export function applyDirFlags(flags: DirFlags): void {
  if (flags.project !== undefined)
    process.env.HHOSTED_PROJECT = path.resolve(flags.project)
  if (flags.home !== undefined)
    process.env.HHOSTED_HOME = path.resolve(flags.home)
}

export type Invocation
  = | { kind: 'help', command?: string }
    | { kind: 'version' }
    | { kind: 'command', argv: string[] }
    | { kind: 'unknown', command: string }

const HELP_TOKENS = new Set(['help', '--help', '-h'])
const VERSION_TOKENS = new Set(['version', '--version', '-v'])
// After a command only the flag forms count: a bare `help` may be an option value (`init --name help`).
const HELP_FLAGS = new Set(['--help', '-h'])
const ID_FIRST = new Set(['start', 'stop', 'free-port', 'restart', 'logs'])
const VERSION_FLAGS = new Set(['--version', '-v'])

/**
 * What the stripped argv means, before citty sees it. `help`/`version` are commands; a help flag after
 * a command keeps it scoped; a first token starting with `-` is the `up` shorthand (`-p 4000`).
 */
export function resolveInvocation(argv: string[], commands: readonly string[]): Invocation {
  if (argv.length === 0)
    return { kind: 'command', argv: ['up'] }

  const first = argv[0]!
  if (HELP_TOKENS.has(first))
    return argv[1] !== undefined && commands.includes(argv[1]) ? { kind: 'help', command: argv[1] } : { kind: 'help' }
  if (VERSION_TOKENS.has(first))
    return { kind: 'version' }

  if (first.startsWith('-'))
    return { kind: 'command', argv: ['up', ...argv] }

  if (!commands.includes(first))
    return { kind: 'unknown', command: first }

  // `start help` may name a server called `help`.
  if (argv.length === 2 && argv[1] === 'help' && !ID_FIRST.has(first))
    return { kind: 'help', command: first }

  for (const arg of argv.slice(1)) {
    // What follows is a server's or job's own command: `add web -- node -v`.
    if (arg === '--')
      break
    if (HELP_FLAGS.has(arg))
      return { kind: 'help', command: first }
    if (VERSION_FLAGS.has(arg))
      return { kind: 'version' }
  }

  return { kind: 'command', argv }
}

const CAMEL = /[A-Z]/g

function kebab(name: string): string {
  return name.replace(CAMEL, match => `-${match.toLowerCase()}`)
}

function aliasesOf(def: ArgsDef[string]): string[] {
  if (def === undefined || !('alias' in def) || def.alias === undefined)
    return []
  return Array.isArray(def.alias) ? def.alias : [def.alias]
}

/** Every spelling that reaches one option (key, kebab form, aliases, `no-`), so a suggestion is always accepted. */
function namesOf(key: string, def: NonNullable<ArgsDef[string]>): string[] {
  return [key, kebab(key), ...aliasesOf(def)]
}

function declaredOptionNames(argsDef: ArgsDef): string[] {
  const names: string[] = []
  for (const [key, def] of Object.entries(argsDef)) {
    if (def === undefined || def.type === 'positional')
      continue
    names.push(...namesOf(key, def))
    if (def.type === 'boolean')
      names.push(...namesOf(key, def).map(name => `no-${name}`))
  }
  return names
}

function findArg(argsDef: ArgsDef, name: string): ArgsDef[string] | undefined {
  for (const [key, def] of Object.entries(argsDef)) {
    if (def === undefined)
      continue
    // A positional is never reachable as `--<key>`.
    if (def.type === 'positional')
      continue
    if (namesOf(key, def).includes(name))
      return def
    if (def.type === 'boolean' && (name === `no-${key}` || name === `no-${kebab(key)}`))
      return def
  }
  return undefined
}

/**
 * citty parses permissively, so a mistyped flag would quietly do nothing. Returns the message to
 * print, or null. `undefined` means the command parses its own argv (`ui-switch`); an empty `{}`
 * means it takes nothing, so everything is refused. A group's flags come from `flagTarget`.
 */
export function rejectUnknownFlags(argv: string[], argsDef: ArgsDef | undefined): string | null {
  if (argsDef === undefined)
    return null

  let positionals = Object.values(argsDef).filter(def => def?.type === 'positional').length

  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]!
    if (token === '--')
      return null
    if (!token.startsWith('-') || token.length === 1) {
      if (positionals === 0)
        return `Unexpected argument '${token}'`
      positionals -= 1
      continue
    }

    const body = token.startsWith('--') ? token.slice(2) : token.slice(1)
    const equals = body.indexOf('=')
    const name = equals === -1 ? body : body.slice(0, equals)
    const def = name.length === 0 ? undefined : findArg(argsDef, name)
    if (def === undefined) {
      const suggested = nearestWord(name, declaredOptionNames(argsDef))
      const hint = suggested === null ? '' : ` — did you mean \`--${suggested}\`?`
      return `Unknown option '${token}'${hint}`
    }
    if (def.type === 'string' && equals === -1 && argv[index + 1] === undefined)
      return `Option '${token}' needs a value`
    if (def.type === 'string' && equals === -1)
      index += 1
  }

  return null
}

type SubCommandsShape = Record<string, CommandShape | (() => CommandShape | Promise<CommandShape>)>

export interface CommandShape {
  args?: ArgsDef | (() => ArgsDef | Promise<ArgsDef>) | Promise<ArgsDef>
  subCommands?: SubCommandsShape | (() => SubCommandsShape | Promise<SubCommandsShape>) | Promise<SubCommandsShape>
}

async function resolveLazy<T>(value: T | (() => T | Promise<T>) | Promise<T> | undefined): Promise<T | undefined> {
  if (value === undefined)
    return undefined
  const resolved = typeof value === 'function' ? await (value as () => T | Promise<T>)() : await value
  return resolved as T
}

/**
 * The definition whose `args` govern this argv: the subcommand's, for a group (`job ls --json`),
 * else the command's own. `CommandShape` rather than `CommandDef` because citty's generic args make
 * two commands' definitions mutually unassignable.
 */
export async function flagTarget(argv: string[], command: CommandShape | undefined): Promise<{ args: ArgsDef | undefined, argsFor: string[] }> {
  if (command === undefined)
    return { args: undefined, argsFor: argv }
  const subCommands = await resolveLazy(command.subCommands)
  if (subCommands === undefined)
    return { args: await resolveLazy(command.args), argsFor: argv }

  // The subcommand is the first bare word; a leading `--` ends the search (`add web -- node server.js`).
  const dashDash = argv.indexOf('--')
  const searchable = dashDash === -1 ? argv : argv.slice(0, dashDash)
  const index = searchable.findIndex(token => !token.startsWith('-'))
  if (index === -1)
    return { args: await resolveLazy(command.args), argsFor: argv }
  const sub = await resolveLazy(subCommands[searchable[index]!])
  if (sub === undefined)
    return { args: await resolveLazy(command.args), argsFor: argv }
  // The subcommand word is consumed by the group, so it is not validated as an argument.
  return { args: await resolveLazy(sub.args), argsFor: [...argv.slice(0, index), ...argv.slice(index + 1)] }
}

export interface UpFlags {
  port?: number
  host?: string
  autostart: boolean
  open: boolean
  foreground: boolean
  printConfig: boolean
}
/** The daemon's argv: never `--foreground` (that makes it the daemon) or `--print-config`. */
export function buildDaemonArgv(flags: UpFlags): string[] {
  const args: string[] = ['up', '--foreground']
  if (flags.port !== undefined)
    args.push('--port', String(flags.port))
  if (flags.host !== undefined)
    args.push('--host', flags.host)
  if (!flags.autostart)
    args.push('--no-autostart')
  if (flags.open)
    args.push('--open')
  return args
}
