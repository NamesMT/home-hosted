import type { PatchFlags } from '#src/cli/patch-args'
import fs from 'node:fs'
import process from 'node:process'
import { defineCommand } from 'citty'
import { confirmed, fail, green, invocation, printJson } from '#src/cli/io'
import { requirePanelApi } from '#src/cli/panel-api'
import { buildPatch, repeatedFlag } from '#src/cli/patch-args'
import { resolveUserPath } from '#src/helpers/paths'
import { errorMessage } from '#src/shared/error-message'

const WHY = 'the running panel owns these settings'
const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const

/** Read a PEM file from disk, keeping private keys out of argv. */
export function readPemFile(rawPath: string | undefined, flag: string): string {
  if (rawPath === undefined || rawPath.trim().length === 0)
    fail(`${flag} needs a path to a PEM file`)
  const full = resolveUserPath(rawPath.trim())
  try {
    return fs.readFileSync(full, 'utf8')
  }
  catch (error) {
    fail(`cannot read ${flag} ${full}: ${errorMessage(error)}`)
  }
}

const SETTINGS_MERGE_KEYS: ReadonlySet<string> = new Set(['control', 'host', 'backups', 'defaults', 'logs', 'notifications'])

/** Collect `--set`/`--unset` plus optional positional `key=value` into a validated patch object. */
export function buildSettingsPatch(input: { field?: string, file?: string, rawArgs: readonly string[], usage: string }): Record<string, unknown> {
  if (input.file !== undefined) {
    const built = buildPatch({ set: [], unset: [], patch: input.file }, { mergeKeys: SETTINGS_MERGE_KEYS })
    if ('error' in built)
      fail(built.error)
    return built.patch
  }
  const set = [
    ...(input.field !== undefined && input.field.length > 0 ? [input.field] : []),
    ...repeatedFlag(input.rawArgs, 'set'),
  ]
  const unset = repeatedFlag(input.rawArgs, 'unset')
  if (set.length === 0 && unset.length === 0)
    fail(input.usage)
  const flags: PatchFlags = { set, unset }
  const built = buildPatch(flags, { mergeKeys: SETTINGS_MERGE_KEYS })
  if ('error' in built)
    fail(built.error)
  return built.patch
}

const showCommand = defineCommand({
  meta: { name: 'show' },
  args: { json: jsonArg },
  async run() {
    printJson(await requirePanelApi('GET', '/api/settings', { why: WHY }))
  },
})

const setCommand = defineCommand({
  meta: { name: 'set' },
  args: {
    field: { type: 'positional', required: false },
    set: { type: 'string' },
    unset: { type: 'string' },
    json: jsonArg,
  },
  async run({ args, rawArgs }) {
    const patch = buildSettingsPatch({
      field: args.field,
      rawArgs,
      usage: `use \`${invocation()} settings set <key=value>\` or \`--set <key=value>\` / \`--unset <key>\``,
    })
    printJson(await requirePanelApi('PATCH', '/api/settings', { why: WHY, body: patch }))
  },
})

const patchCommand = defineCommand({
  meta: { name: 'patch' },
  args: {
    file: { type: 'string' },
    json: jsonArg,
  },
  async run({ args, rawArgs }) {
    if (args.file === undefined || args.file.length === 0)
      fail(`use \`${invocation()} settings patch --file <path|->\``)
    const patch = buildSettingsPatch({
      file: args.file,
      rawArgs,
      usage: `use \`${invocation()} settings patch --file <path|->\``,
    })
    printJson(await requirePanelApi('PATCH', '/api/settings', { why: WHY, body: patch }))
  },
})

const tlsSetCommand = defineCommand({
  meta: { name: 'set' },
  args: {
    cert: { type: 'string', description: 'path to the PEM certificate file' },
    key: { type: 'string', description: 'path to the PEM private key file' },
    json: jsonArg,
  },
  async run({ args }) {
    const certificate = readPemFile(args.cert, '--cert')
    const privateKey = readPemFile(args.key, '--key')
    const result = await requirePanelApi('POST', '/api/settings/tls', {
      why: 'the panel stores and reloads its TLS certificate',
      body: { certificate, privateKey },
    })
    if (args.json === true)
      return printJson(result)
    process.stdout.write(`${green('saved')} panel TLS certificate${result.rebinding === true ? ` — reloading at ${String(result.targetUrl ?? '')}` : ''}\n`)
  },
})

const tlsClearCommand = defineCommand({
  meta: { name: 'clear' },
  args: {
    yes: { type: 'boolean', alias: 'y', description: 'remove without asking' },
    json: jsonArg,
  },
  async run({ args }) {
    if (!await confirmed('remove the panel\'s TLS certificate and private key', args.yes === true))
      fail('nothing removed')
    const result = await requirePanelApi('DELETE', '/api/settings/tls', {
      why: 'the panel stores and reloads its TLS certificate',
    })
    if (args.json === true)
      return printJson(result)
    process.stdout.write(`${green('removed')} panel TLS certificate${result.rebinding === true ? ` — reloading at ${String(result.targetUrl ?? '')}` : ''}\n`)
  },
})

const TLS_SUBCOMMANDS = { set: tlsSetCommand, clear: tlsClearCommand }

const tlsCommand = defineCommand({
  meta: { name: 'tls' },
  args: { command: { type: 'positional', required: false } },
  subCommands: TLS_SUBCOMMANDS,
  run({ args }) {
    if (!Object.hasOwn(TLS_SUBCOMMANDS, String(args.command ?? '')))
      fail(`use \`${invocation()} settings tls ${Object.keys(TLS_SUBCOMMANDS).join('|')}\``)
  },
})

const SUBCOMMANDS = {
  show: showCommand,
  set: setCommand,
  patch: patchCommand,
  tls: tlsCommand,
}

export const settingsCommand = defineCommand({
  meta: { name: 'settings' },
  args: { command: { type: 'positional', required: false } },
  subCommands: SUBCOMMANDS,
  run({ args }) {
    if (!Object.hasOwn(SUBCOMMANDS, String(args.command ?? '')))
      fail(`use \`${invocation()} settings ${Object.keys(SUBCOMMANDS).join('|')}\``)
  },
})
