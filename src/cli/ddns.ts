import type { DdnsConfig, DdnsDomain, DdnsProviderInfo, DdnsView } from '#src/shared/contracts'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { type } from 'arktype'
import { defineCommand } from 'citty'
import { confirmed, fail, printJson, promptHidden, refusal } from '#src/cli/io'
import { requirePanelApi } from '#src/cli/panel-api'
import { configTag } from '#src/helpers/config-tag'
import { ddnsDomainSchema } from '#src/shared/contracts/ddns'
import { isRecord } from '#src/shared/shape'

const common = { workspace: { type: 'string', alias: 'w' }, json: { type: 'boolean' } } as const
const positional = { type: 'positional', required: true } as const
const why = 'the panel manages DNS updates and stores provider credentials'

async function credentials(provider: DdnsProviderInfo, stdin: boolean) {
  if (stdin) {
    let input: unknown
    try {
      input = JSON.parse(readFileSync(0, 'utf8'))
    }
    catch {
      fail('expected a JSON object of credential fields on stdin')
    }
    if (!isRecord(input) || Object.entries(input).some(([key, value]) => typeof value !== 'string' || !provider.fields.some(field => field.key === key)))
      fail(`expected string values for these credential fields: ${provider.fields.map(field => field.key).join(', ')}`)
    return input
  }
  if (!process.stdin.isTTY)
    fail('use a terminal for hidden prompts or pipe a JSON object with --stdin')
  const values: Record<string, string> = {}
  for (const field of provider.fields) {
    const value = await promptHidden(`${field.label}${field.optional ? ' (optional)' : ''}: `)
    if (value)
      values[field.key] = value
  }
  return values
}

function report({ config, credentials, status }: DdnsView, json?: boolean) {
  if (json)
    return printJson({ config, credentials, status })
  const lines = [`Dynamic DNS: ${config.enabled ? 'on' : 'off'}${status.running ? ' (checking)' : ''}`]
  lines.push(`Interval: ${config.intervalMs / 1000}s · default TTL: ${config.ttl}`)
  for (const family of ['ipv4', 'ipv6'] as const)
    lines.push(`${family}: ${config[family].enabled ? status[family] ?? 'on' : 'off'} (${config[family].url || 'built-in detectors'})`)
  for (const { id, provider, label } of config.accounts)
    lines.push(`${id} (${label ? `${label}, ` : ''}${provider}) — credentials ${credentials.includes(id) ? 'stored' : 'missing'}`)
  for (const domain of config.domains) {
    const options = [domain.zone && `zone ${domain.zone}`, domain.ttl && `TTL ${domain.ttl}`, domain.proxied && 'proxied'].filter(Boolean)
    for (const type of domain.types) {
      const record = status.records.find(item => item.host === domain.host && item.type === type && item.account === domain.account)
      lines.push(`${domain.host} ${type} (${[domain.account, ...options].join(', ')}) — ${domain.enabled ? record?.state ?? 'pending' : 'disabled'} ${record?.ip ?? ''} ${record?.message ?? ''}`.trim())
    }
  }
  if (status.lastResult)
    lines.push(status.lastResult)
  process.stdout.write(`${lines.join('\n')}\n`)
}

async function read(workspace?: string) {
  return await requirePanelApi('GET', '/api/ddns', { why, query: { workspace } }) as unknown as DdnsView
}

interface Options { workspace?: string, json?: boolean }

async function edit(args: Options, change: (view: DdnsView) => void | Promise<void>) {
  const view = await read(args.workspace)
  const query = { workspace: args.workspace, ifConfig: configTag(view.config) }
  await change(view)
  const saved = await requirePanelApi('PUT', '/api/ddns', { why, query, body: view.config })
  report(saved as unknown as DdnsView, args.json)
}

function toggle(enabled: boolean) {
  return defineCommand({
    args: common,
    run: ({ args }) => edit(args, ({ config }) => {
      config.enabled = enabled
    }),
  })
}

const text = { type: 'string' } as const
const yes = { type: 'boolean', alias: 'y' } as const
const recordFlags = { host: positional, account: text, types: text, ttl: text, zone: text, proxied: text, enabled: text }

function seconds(value: string, flag: string, min = 1) {
  const n = Number(value)
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(n) || n < min)
    fail(`--${flag} needs a whole number of seconds (at least ${min})`)
  return n
}

function switchValue(value: string, flag: string) {
  if (value !== 'on' && value !== 'off')
    fail(`--${flag} needs on or off`)
  return value === 'on'
}

function findDomain(config: DdnsConfig, host: string, match?: string) {
  const selector = match?.toUpperCase()
  if (selector !== undefined && selector !== 'A' && selector !== 'AAAA')
    fail('--match needs A or AAAA')
  const found = config.domains.filter(domain => domain.host.toLowerCase() === host.toLowerCase()
    && (selector === undefined || domain.types.includes(selector)))
  if (found.length === 0)
    fail('no matching DDNS entry — see ddns status')
  if (found.length > 1)
    fail('multiple entries for this hostname — select one with --match A or --match AAAA')
  const domain = found[0]!
  if (match !== undefined && domain.types.length > 1)
    fail('this entry manages both A and AAAA — omit --match to target both or use edit --types to keep one')
  return domain
}

interface RecordOptions {
  host: string
  types?: string
  account?: string
  zone?: string
  ttl?: string
  proxied?: string
  enabled?: string
}

function updateDomain(view: DdnsView, args: RecordOptions, current?: DdnsDomain) {
  const { config, credentials, providers } = view
  const account = args.account ?? current?.account
  const owner = config.accounts.find(item => item.id === account)
  if (!owner)
    fail('choose an existing --account from ddns status')
  const provider = providers.find(item => item.id === owner.provider)
  if (!provider)
    fail('the configured provider is unavailable — check ddns providers')
  const types = args.types?.toUpperCase().split(',').map(t => t.trim()) ?? current?.types ?? ['A']
  if (types.some(t => t !== 'A' && t !== 'AAAA') || new Set(types).size !== types.length)
    fail('--types needs A, AAAA or A,AAAA')
  const domain = ddnsDomainSchema({ ...current, host: current?.host ?? args.host, account, types })
  if (domain instanceof type.errors)
    fail('expected a hostname like hello.example.org, without a scheme or port')
  if (args.enabled !== undefined)
    domain.enabled = switchValue(args.enabled, 'enabled')
  if (args.proxied !== undefined)
    domain.proxied = switchValue(args.proxied, 'proxied')
  if (args.zone === 'auto')
    delete domain.zone
  else if (args.zone !== undefined)
    domain.zone = args.zone
  if (args.ttl === 'default')
    delete domain.ttl
  else if (args.ttl !== undefined)
    domain.ttl = seconds(args.ttl, 'ttl')
  if (domain.proxied && !provider.proxied)
    fail(`${provider.label} does not support proxying — use --proxied off`)
  if (domain.ttl !== undefined && !provider.ttl)
    fail(`${provider.label} does not support a record TTL — use --ttl default`)
  if (domain.enabled) {
    if (!credentials.includes(owner.id))
      fail('store credentials for this account first with ddns credentials')
    for (const t of domain.types) {
      const family = t === 'AAAA' ? 'ipv6' : 'ipv4'
      if (!config[family].enabled)
        fail(`${t} records need ${family} detection — run ddns settings --${family} on in this workspace first`)
    }
  }
  if (current)
    config.domains[config.domains.indexOf(current)] = domain
  else
    config.domains.push(domain)
}

const commands = {
  'status': defineCommand({
    args: common,
    async run({ args }) {
      report(await read(args.workspace), args.json)
    },
  }),
  'providers': defineCommand({
    args: common,
    async run({ args }) {
      const { providers } = await read(args.workspace)
      if (args.json)
        return printJson(providers)
      for (const provider of providers)
        process.stdout.write(`${provider.id} — ${provider.label} (${provider.families.join(', ')}): ${provider.fields.map(field => field.key).join(', ')}\n`)
    },
  }),
  'account': defineCommand({
    args: { ...common, id: positional, provider: text, label: text },
    run: ({ args }) => edit(args, ({ config, providers }) => {
      const existing = config.accounts.find(item => item.id === args.id)
      if (existing) {
        if (args.provider !== undefined || args.label === undefined)
          fail('account already exists — use --label alone to relabel it or ddns credentials to replace credentials')
        existing.label = args.label
        return
      }
      if (!args.provider || !providers.some(item => item.id === args.provider))
        fail('unknown provider — see ddns providers')
      config.accounts.push({ id: args.id, provider: args.provider, label: args.label ?? '' })
    }),
  }),
  'credentials': defineCommand({
    args: { ...common, id: positional, stdin: { type: 'boolean' } },
    async run({ args }) {
      const { config, providers } = await read(args.workspace)
      const account = config.accounts.find(item => item.id === args.id)
      if (!account)
        fail('unknown account — see ddns status or declare it with ddns account')
      const provider = providers.find(item => item.id === account.provider)
      if (!provider)
        fail('the configured provider is unavailable — check ddns providers')
      const body = { provider: provider.id, credentials: await credentials(provider, args.stdin === true) }
      const query = { workspace: args.workspace, ifConfig: configTag(config) }
      const saved = await requirePanelApi('PUT', `/api/ddns/credentials/${encodeURIComponent(args.id)}`, { why, query, body })
      report(saved as unknown as DdnsView, args.json)
    },
  }),
  'clear-credentials': defineCommand({
    args: { ...common, id: positional, yes },
    async run({ args }) {
      const view = await read(args.workspace)
      if (!view.config.accounts.some(account => account.id === args.id))
        fail('unknown account — see ddns status')
      if (!await confirmed(`forget credentials for ${args.id}, stopping its updates and any DNS-01 renewals that use it`, args.yes === true))
        fail('nothing removed')
      const query = { workspace: args.workspace, ifConfig: configTag(view.config) }
      const saved = await requirePanelApi('DELETE', `/api/ddns/credentials/${encodeURIComponent(args.id)}`, { why, query })
      report(saved as unknown as DdnsView, args.json)
    },
  }),
  'check': defineCommand({
    args: { ...common, yes },
    async run({ args }) {
      const { config, status } = await read(args.workspace)
      if (!await confirmed('force DNS updates for all enabled entries, even when scheduled updates are off', args.yes === true))
        fail('no updates requested')
      const query = { workspace: args.workspace, ifConfig: configTag(config) }
      // A forced pass can queue behind another ten-minute pass.
      const result = await requirePanelApi('POST', '/api/ddns/check', { why, query, timeoutMs: 21 * 60_000 }) as unknown as DdnsView
      report(result, args.json)
      if (result.status.lastRunAt === status.lastRunAt || configTag(result.config) !== query.ifConfig) {
        refusal('cannot confirm a completed pass for these settings — inspect ddns status before retrying')
        process.exitCode = 1
        return
      }
      const failed = result.status.records.some((record) => {
        if (record.state !== 'error' && record.state !== 'skipped')
          return false
        return result.config.domains.some(domain => domain.enabled && domain.host === record.host && domain.types.includes(record.type))
      })
      if (failed)
        process.exitCode = 1
    },
  }),
  'settings': defineCommand({
    args: { ...common, 'ipv4': text, 'ipv6': text, 'ipv4-url': text, 'ipv6-url': text, 'interval': text, 'ttl': text },
    run: ({ args }) => edit(args, ({ config }) => {
      if ([args.ipv4, args.ipv6, args['ipv4-url'], args['ipv6-url'], args.interval, args.ttl].every(v => v === undefined))
        fail('specify a setting to change — see ddns --help')
      for (const family of ['ipv4', 'ipv6'] as const) {
        const enabled = args[family]
        if (enabled !== undefined)
          config[family].enabled = switchValue(enabled, family)
        const url = args[`${family}-url`]
        if (url !== undefined) {
          if (url !== 'default' && (!URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol)))
            fail(`--${family}-url needs an HTTP(S) URL or default`)
          config[family].url = url === 'default' ? '' : url
        }
      }
      if (args.interval !== undefined) {
        config.intervalMs = seconds(args.interval, 'interval', 60) * 1000
        if (!Number.isSafeInteger(config.intervalMs))
          fail('--interval is too large')
      }
      if (args.ttl !== undefined)
        config.ttl = seconds(args.ttl, 'ttl')
    }),
  }),
  'add': defineCommand({
    args: { ...common, ...recordFlags, account: { type: 'string', required: true } },
    run: ({ args }) => edit(args, view => updateDomain(view, args)),
  }),
  'edit': defineCommand({
    args: { ...common, ...recordFlags, match: text },
    run: ({ args }) => edit(args, (view) => {
      if ([args.account, args.types, args.proxied, args.enabled, args.zone, args.ttl].every(v => v === undefined))
        fail('specify a record setting to change — see ddns --help')
      updateDomain(view, args, findDomain(view.config, args.host, args.match))
    }),
  }),
  'rm': defineCommand({
    args: { ...common, host: positional, match: text, yes },
    run: ({ args }) => edit(args, async ({ config }) => {
      const domain = findDomain(config, args.host, args.match)
      if (!await confirmed(`stop managing ${domain.host} (${domain.types.join(', ')}) via ${domain.account}, leaving DNS records in place`, args.yes === true))
        fail('nothing removed')
      config.domains.splice(config.domains.indexOf(domain), 1)
    }),
  }),
  'rm-account': defineCommand({
    args: { ...common, id: positional, yes },
    run: ({ args }) => edit(args, async ({ config }) => {
      const account = config.accounts.find(item => item.id === args.id)
      if (!account)
        fail('unknown DDNS account — see ddns status')
      if (config.domains.some(domain => domain.account === account.id))
        fail('remove or reassign the hostnames using this account first')
      if (!await confirmed(`remove ${account.id} and its credentials, including any used for DNS-01 certificates`, args.yes === true))
        fail('nothing removed')
      config.accounts.splice(config.accounts.indexOf(account), 1)
    }),
  }),
  'on': toggle(true),
  'off': toggle(false),
}

export const ddnsCommand = defineCommand({
  args: { command: { type: 'positional', required: false } },
  subCommands: commands,
  run({ args }) {
    if (!Object.hasOwn(commands, String(args.command)))
      fail(`use ddns ${Object.keys(commands).join('|')}`)
  },
})
