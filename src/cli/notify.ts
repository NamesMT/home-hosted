/**
 * `notify` — workspace notification destinations (Telegram and webhooks), bot tokens, alert
 * defaults, quiet hours, offline previews and live test sends.
 */
import type { DestinationStatusView, NotificationView, WorkspaceSettingsView } from '#src/shared/contracts'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, confirmed, dim, fail, green, invocation, printJson, promptHidden } from '#src/cli/io'
import { openOfflineStore } from '#src/cli/offline-store'
import { requirePanelApi } from '#src/cli/panel-api'
import { parseValue, repeatedFlag } from '#src/cli/patch-args'

const WHY = 'the panel manages workspace notifications and stores bot tokens'
const ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/
const QUIET_RANGE = /^((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d)$/
const POLICY_KEYS = new Set([
  'onCrash',
  'onUnhealthy',
  'onForcedRestart',
  'onRecovered',
  'onHost',
  'onDdns',
  'onBackup',
  'onCertificate',
  'onAccess',
  'cooldownMs',
])

const common = {
  workspace: { type: 'string', alias: 'w', description: 'the workspace (default: the panel\'s default workspace)' },
  json: { type: 'boolean', description: 'print one document on stdout' },
} as const

interface DestinationPatch {
  kind: 'telegram' | 'webhook'
  id: string
  enabled?: boolean
  useOwnSettings?: boolean
  chatId?: string
  url?: string
  method?: 'POST' | 'PUT'
  format?: 'json' | 'text'
  headers?: string
  onCrash?: boolean
  onUnhealthy?: boolean
  onForcedRestart?: boolean
  onRecovered?: boolean
  onHost?: boolean
  onDdns?: boolean
  onBackup?: boolean
  onCertificate?: boolean
  onAccess?: boolean
  cooldownMs?: number
}

function toDestinationPatch(row: DestinationStatusView): DestinationPatch {
  const base: DestinationPatch = {
    kind: row.kind,
    id: row.id,
    enabled: row.enabled,
    useOwnSettings: row.useOwnSettings,
    onCrash: row.onCrash,
    onUnhealthy: row.onUnhealthy,
    onForcedRestart: row.onForcedRestart,
    onRecovered: row.onRecovered,
    onHost: row.onHost,
    ...(row.onDdns === undefined ? {} : { onDdns: row.onDdns }),
    ...(row.onBackup === undefined ? {} : { onBackup: row.onBackup }),
    ...(row.onCertificate === undefined ? {} : { onCertificate: row.onCertificate }),
    ...(row.onAccess === undefined ? {} : { onAccess: row.onAccess }),
    cooldownMs: row.cooldownMs,
  }
  if (row.kind === 'telegram') {
    return { ...base, chatId: row.chatId ?? '' }
  }
  return {
    ...base,
    url: row.url ?? '',
    method: row.method ?? 'POST',
    format: row.format ?? 'json',
    headers: row.headers ?? '',
  }
}

function switchValue(raw: string | undefined, flag: string): boolean | undefined {
  if (raw === undefined)
    return undefined
  if (raw !== 'on' && raw !== 'off')
    fail(`${flag} needs on or off`)
  return raw === 'on'
}

function requireId(raw: unknown, usage: string): string {
  const id = typeof raw === 'string' ? raw.trim() : ''
  if (id.length === 0)
    fail(`which destination? \`${invocation()} notify ${usage}\``)
  if (!ID_PATTERN.test(id))
    fail(`invalid destination id "${id}" — use lowercase letters, digits, - and _, starting with a letter or digit`)
  return id
}

function parsePolicySets(rawArgs: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const entry of repeatedFlag(rawArgs, 'set')) {
    const eq = entry.indexOf('=')
    if (eq <= 0)
      fail(`--set needs key=value (got "${entry}")`)
    const key = entry.slice(0, eq).trim()
    if (!POLICY_KEYS.has(key))
      fail(`unknown policy key "${key}" — valid keys: ${[...POLICY_KEYS].join(', ')}`)
    out[key] = parseValue(entry.slice(eq + 1))
  }
  return out
}

async function readWorkspaceSettings(workspace?: string): Promise<WorkspaceSettingsView> {
  return await requirePanelApi('GET', '/api/settings/workspace', { why: WHY, query: { workspace } }) as unknown as WorkspaceSettingsView
}

async function patchNotifications(workspace: string | undefined, notifications: Record<string, unknown>, ifDestinations?: string): Promise<WorkspaceSettingsView> {
  return await requirePanelApi('PATCH', '/api/settings/workspace', {
    why: WHY,
    query: { workspace, ...(ifDestinations === undefined ? {} : { ifDestinations }) },
    body: { notifications },
  }) as unknown as WorkspaceSettingsView
}

/** Redact header values in CLI JSON output so auth headers (e.g. Bearer tokens) are never echoed. */
function redactHeaders(raw: string | null): string | null {
  if (raw === null || raw.trim().length === 0)
    return raw
  return raw.split('\n').map((line) => {
    const colon = line.indexOf(':')
    return colon === -1 ? '[redacted]' : `${line.slice(0, colon)}: [redacted]`
  }).join('\n')
}

export function redactNotifications(notifications: NotificationView): NotificationView {
  if (!notifications.destinations)
    return notifications
  return {
    ...notifications,
    destinations: notifications.destinations.map(dest =>
      dest.kind === 'webhook' ? { ...dest, headers: redactHeaders(dest.headers) } : dest,
    ),
  }
}

function requireDestinationsTag(view: WorkspaceSettingsView): string {
  const tag = view.notifications.destinationsTag
  if (typeof tag !== 'string' || tag.length === 0)
    fail(`the running panel predates guarded notification edits — \`${invocation()} restart\` it on this release before changing destinations`)
  return tag
}

function printSummary(view: WorkspaceSettingsView, json?: boolean): void {
  const notifications: NotificationView = view.notifications
  if (json === true) {
    printJson({ workspaceId: view.id, notifications: redactNotifications(notifications) })
    return
  }
  const destinations = notifications.destinations ?? []
  const quiet = notifications.quietHours
  process.stdout.write(`${bold(`Notifications (${view.id})`)}\n`)
  process.stdout.write(`  quiet hours  ${quiet ? `${quiet.from}-${quiet.to}` : 'off'}${notifications.held ? ` (${notifications.held} held)` : ''}\n`)
  if (destinations.length === 0) {
    process.stdout.write(`${dim(`  no destinations — \`${invocation()} notify add <id> --kind telegram|webhook\``)}\n`)
    return
  }
  for (const dest of destinations) {
    const state = dest.enabled ? green('on') : dim('off')
    const detail = dest.kind === 'telegram'
      ? `chat ${dest.chatId || '(unset)'} · token ${dest.tokenSet ? 'stored' : 'missing'}`
      : `${dest.method ?? 'POST'} ${dest.url || '(unset)'} (${dest.format ?? 'json'})`
    const last = dest.lastResult ? ` · last: ${dest.lastResult}` : ''
    process.stdout.write(`  ${bold(dest.id)} (${dest.kind}, ${state}) — ${detail}${last}\n`)
  }
}

const lsCommand = defineCommand({
  meta: { name: 'ls' },
  args: common,
  async run({ args }) {
    printSummary(await readWorkspaceSettings(args.workspace), args.json)
  },
})

const destinationFlags = {
  'id': { type: 'positional', required: false },
  'chat-id': { type: 'string' },
  'url': { type: 'string' },
  'method': { type: 'string' },
  'format': { type: 'string' },
  'header': { type: 'string' },
  'headers-stdin': { type: 'boolean' },
  'enabled': { type: 'string' },
  'use-own-settings': { type: 'string' },
  'set': { type: 'string' },
  ...common,
} as const

function applyDestinationOptions(
  target: DestinationPatch,
  args: Record<string, unknown>,
  rawArgs: readonly string[],
  options: { clearHeaders?: boolean } = {},
): DestinationPatch {
  const next: DestinationPatch = { ...target }
  const enabled = switchValue(args.enabled as string | undefined, '--enabled')
  if (enabled !== undefined)
    next.enabled = enabled
  const useOwn = switchValue(args['use-own-settings'] as string | undefined, '--use-own-settings')
  if (useOwn !== undefined)
    next.useOwnSettings = useOwn

  const headers = repeatedFlag(rawArgs, 'header')
  const headersFromStdin = args['headers-stdin'] === true
  if (headersFromStdin && (headers.length > 0 || options.clearHeaders))
    fail('--headers-stdin cannot be combined with --header or --clear-headers')
  if (target.kind === 'telegram') {
    if (args.url !== undefined || args.method !== undefined || args.format !== undefined || headers.length > 0 || headersFromStdin || options.clearHeaders)
      fail('webhook flags (--url, --method, --format, --header, --headers-stdin) do not apply to a telegram destination')
    if (args['chat-id'] !== undefined)
      next.chatId = String(args['chat-id']).trim()
  }
  else {
    if (args['chat-id'] !== undefined)
      fail('--chat-id only applies to a telegram destination')
    if (args.url !== undefined)
      next.url = String(args.url).trim()
    if (args.method !== undefined) {
      const method = String(args.method).trim().toUpperCase()
      if (method !== 'POST' && method !== 'PUT')
        fail('--method needs POST or PUT')
      next.method = method
    }
    if (args.format !== undefined) {
      const format = String(args.format).trim().toLowerCase()
      if (format !== 'json' && format !== 'text')
        fail('--format needs json or text')
      next.format = format
    }
    if (options.clearHeaders) {
      next.headers = ''
    }
    else if (headersFromStdin) {
      const value = readFileSync(0, 'utf8').replace(/\r\n/g, '\n').trim()
      if (value.length === 0)
        fail('--headers-stdin received empty input — use --clear-headers to clear headers')
      next.headers = value
    }
    else if (headers.length > 0) {
      next.headers = headers.join('\n')
    }
  }

  const policySets = parsePolicySets(rawArgs)
  if (Object.keys(policySets).length > 0) {
    if (useOwn === false)
      fail('--set policy keys cannot be combined with --use-own-settings off')
    next.useOwnSettings = true
    Object.assign(next, policySets)
  }
  return next
}

const addCommand = defineCommand({
  meta: { name: 'add' },
  args: {
    ...destinationFlags,
    kind: { type: 'string' },
  },
  async run({ args, rawArgs }) {
    const id = requireId(args.id, 'add <id> --kind telegram|webhook')
    const kind = args.kind?.trim().toLowerCase()
    if (kind !== 'telegram' && kind !== 'webhook')
      fail('--kind needs telegram or webhook')
    const current = await readWorkspaceSettings(args.workspace)
    const existing = current.notifications.destinations ?? []
    if (existing.some(dest => dest.id === id))
      fail(`destination "${id}" already exists — use \`${invocation()} notify edit ${id}\``)

    const base: DestinationPatch = kind === 'telegram'
      ? { kind: 'telegram', id, enabled: false, useOwnSettings: false, chatId: '' }
      : { kind: 'webhook', id, enabled: true, useOwnSettings: false, url: '', method: 'POST', format: 'json', headers: '' }
    const created = applyDestinationOptions(base, args, rawArgs)
    if (created.kind === 'webhook' && (!created.url || created.url.length === 0))
      fail('a webhook destination needs --url <http(s)://...>')

    const saved = await patchNotifications(args.workspace, {
      destinations: [...existing.map(toDestinationPatch), created],
    }, requireDestinationsTag(current))
    printSummary(saved, args.json)
  },
})

const editCommand = defineCommand({
  meta: { name: 'edit' },
  args: {
    ...destinationFlags,
    'clear-headers': { type: 'boolean' },
  },
  async run({ args, rawArgs }) {
    const id = requireId(args.id, 'edit <id> [options]')
    const current = await readWorkspaceSettings(args.workspace)
    const existing = current.notifications.destinations ?? []
    const found = existing.find(dest => dest.id === id)
    if (found === undefined)
      fail(`unknown destination "${id}" — see \`${invocation()} notify ls\``)

    const updated = applyDestinationOptions(toDestinationPatch(found), args, rawArgs, { clearHeaders: args['clear-headers'] === true })
    const saved = await patchNotifications(args.workspace, {
      destinations: existing.map(dest => dest.id === id ? updated : toDestinationPatch(dest)),
    }, requireDestinationsTag(current))
    printSummary(saved, args.json)
  },
})

const rmCommand = defineCommand({
  meta: { name: 'rm' },
  args: {
    id: { type: 'positional', required: false },
    yes: { type: 'boolean', alias: 'y' },
    ...common,
  },
  async run({ args }) {
    const id = requireId(args.id, 'rm <id>')
    const current = await readWorkspaceSettings(args.workspace)
    const existing = current.notifications.destinations ?? []
    if (!existing.some(dest => dest.id === id))
      fail(`unknown destination "${id}" — see \`${invocation()} notify ls\``)
    if (!await confirmed(`remove notification destination ${id} (and any stored bot token)`, args.yes === true))
      fail('nothing removed')
    const saved = await patchNotifications(args.workspace, {
      destinations: existing.filter(dest => dest.id !== id).map(toDestinationPatch),
    }, requireDestinationsTag(current))
    if (args.json === true)
      return printJson({ ok: true, id, workspaceId: saved.id })
    process.stdout.write(`${green('removed')} destination ${id}\n`)
  },
})

const tokenCommand = defineCommand({
  meta: { name: 'token' },
  args: {
    id: { type: 'positional', required: false },
    stdin: { type: 'boolean' },
    clear: { type: 'boolean' },
    yes: { type: 'boolean', alias: 'y' },
    ...common,
  },
  async run({ args }) {
    const id = requireId(args.id, 'token <id> [--stdin | --clear]')
    if (args.clear === true && args.stdin === true)
      fail('--clear and --stdin cannot be combined')
    if (args.clear === true) {
      if (!await confirmed(`forget the Telegram bot token for destination ${id}`, args.yes === true))
        fail('nothing removed')
      const result = await requirePanelApi('DELETE', `/api/notifications/destinations/${encodeURIComponent(id)}/token`, {
        why: WHY,
        query: { workspace: args.workspace },
      })
      if (args.json === true)
        return printJson(result)
      process.stdout.write(`${green('cleared')} token for ${id}\n`)
      return
    }
    let botToken: string
    if (args.stdin === true) {
      botToken = readFileSync(0, 'utf8').trim()
    }
    else {
      if (!process.stdin.isTTY)
        fail('use a terminal for a hidden prompt, or pipe the bot token with --stdin')
      botToken = (await promptHidden('Telegram bot token: ')).trim()
    }
    if (botToken.length === 0)
      fail('bot token cannot be empty — use --clear to forget it')
    const result = await requirePanelApi('PUT', `/api/notifications/destinations/${encodeURIComponent(id)}/token`, {
      why: WHY,
      query: { workspace: args.workspace },
      body: { botToken },
    })
    if (args.json === true)
      return printJson(result)
    const bot = typeof result.username === 'string' && result.username.length > 0 ? ` (@${result.username})` : ''
    process.stdout.write(`${green('stored')} verified bot token for ${id}${bot}\n`)
  },
})

const detectChatsCommand = defineCommand({
  meta: { name: 'detect-chats' },
  args: {
    id: { type: 'positional', required: false },
    ...common,
  },
  async run({ args }) {
    const id = requireId(args.id, 'detect-chats <id>')
    const result = await requirePanelApi('POST', `/api/notifications/destinations/${encodeURIComponent(id)}/detect-chats`, {
      why: WHY,
      query: { workspace: args.workspace },
      body: {},
    }) as { chats: Array<{ id: string | number, title: string }> }
    if (args.json === true)
      return printJson(result)
    if (result.chats.length === 0) {
      process.stdout.write(`${dim('no chats seen yet — message your bot in Telegram, then run detect-chats again')}\n`)
      return
    }
    for (const chat of result.chats)
      process.stdout.write(`${bold(String(chat.id))}  ${chat.title}\n`)
  },
})

const defaultsCommand = defineCommand({
  meta: { name: 'defaults' },
  args: {
    'set': { type: 'string' },
    'quiet-hours': { type: 'string' },
    ...common,
  },
  async run({ args, rawArgs }) {
    const defaults = parsePolicySets(rawArgs)
    const patch: Record<string, unknown> = {}
    if (Object.keys(defaults).length > 0)
      patch.defaults = defaults
    if (args['quiet-hours'] !== undefined) {
      const raw = args['quiet-hours'].trim()
      if (raw === 'off') {
        patch.quietHours = null
      }
      else {
        const match = QUIET_RANGE.exec(raw)
        if (match === null)
          fail('--quiet-hours needs HH:MM-HH:MM (24-hour clock, e.g. 23:00-07:00) or off')
        patch.quietHours = { from: match[1]!, to: match[2]! }
      }
    }
    if (Object.keys(patch).length === 0)
      fail(`nothing to change — pass --set <key=value> or --quiet-hours <HH:MM-HH:MM|off>`)
    printSummary(await patchNotifications(args.workspace, patch), args.json)
  },
})

const previewCommand = defineCommand({
  meta: { name: 'preview' },
  args: common,
  async run({ args }) {
    const { store, id } = await openOfflineStore(args.workspace, { write: false })
    const { testTelegramMessage, testWebhookEvent } = await import('#src/services/notifications')
    const { webhookPayload } = await import('#src/providers/webhook')
    const destinations = store.notifications.destinations.map((target) => {
      const { id: destId, kind, enabled } = target
      if (target.kind === 'telegram')
        return { id: destId, kind, enabled, message: testTelegramMessage() }
      const payload = webhookPayload(testWebhookEvent())
      return { id: destId, kind, enabled, method: target.method, format: target.format, message: target.format === 'text' ? payload.message : payload }
    })
    printJson({ workspaceId: id, destinations })
  },
})

const testCommand = defineCommand({
  meta: { name: 'test' },
  args: {
    'id': { type: 'positional', required: false },
    'chat-id': { type: 'string' },
    'yes': { type: 'boolean', alias: 'y' },
    ...common,
  },
  async run({ args }) {
    const id = requireId(args.id, 'test <id>')
    if (!await confirmed(`send a live test notification to destination ${id}`, args.yes === true))
      fail('nothing sent')
    const chatId = args['chat-id']?.trim()
    const result = await requirePanelApi('POST', `/api/notifications/destinations/${encodeURIComponent(id)}/test`, {
      why: WHY,
      query: { workspace: args.workspace },
      body: chatId ? { chatId } : {},
    })
    if (args.json === true)
      return printJson(result)
    process.stdout.write(`${green('sent')} test notification to ${id}\n`)
  },
})

const SUBCOMMANDS = {
  'ls': lsCommand,
  'add': addCommand,
  'edit': editCommand,
  'rm': rmCommand,
  'token': tokenCommand,
  'detect-chats': detectChatsCommand,
  'defaults': defaultsCommand,
  'preview': previewCommand,
  'test': testCommand,
}

export const notifyCommand = defineCommand({
  meta: { name: 'notify' },
  args: { command: { type: 'positional', required: false } },
  subCommands: SUBCOMMANDS,
  run({ args }) {
    if (!Object.hasOwn(SUBCOMMANDS, String(args.command ?? '')))
      fail(`use \`${invocation()} notify ${Object.keys(SUBCOMMANDS).join('|')}\``)
  },
})
