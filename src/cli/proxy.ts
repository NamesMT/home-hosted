/**
 * `proxy` — the reverse proxy's routes, settings, certificates and engine, through the running
 * panel's API: its validation, exposure check and refusals are the route's own. Without a panel
 * every subcommand is refused.
 *
 * A write the panel saved but the engine did not apply (`applyError`) says so and exits 1.
 */
import type { ProxyPatch, ProxyRoute, ProxyRoutePatch, ProxyView } from '#src/shared/contracts'
import process from 'node:process'
import { defineCommand } from 'citty'
import { parseEntryRef } from '#src/cli/entry-ref'
import { bold, confirmed, dim, fail, green, invocation, paint, printJson, refusal } from '#src/cli/io'
import { answered, panelApi, requirePanelApi } from '#src/cli/panel-api'
import { readPemFile } from '#src/cli/settings'
import { commaList, decimalPort } from '#src/cli/values'
import { configTag } from '#src/helpers/config-tag'
import { shellQuote } from '#src/helpers/shell'
import { accessSummary } from '#src/shared/proxy-access'

const WHY = 'the panel owns the routes and the engine'
const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const
const idArg = { type: 'positional', required: false, description: 'the route id, from `proxy ls`' } as const
const CERT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/

/** Longer than the panel's own limit on the download. */
const INSTALL_TIMEOUT_MS = 16 * 60_000

async function readView(): Promise<ProxyView> {
  return await requirePanelApi('GET', '/api/proxy', { why: WHY }) as unknown as ProxyView
}

async function patchProxy(body: ProxyPatch): Promise<ProxyView> {
  return await requirePanelApi('PATCH', '/api/proxy', { body, why: WHY }) as unknown as ProxyView
}

/**
 * The API replaces the table whole, so it is read right before the write (never before a question), and
 * read again when someone else changed it in between. A panel from before `ifRoutes` ignores it.
 */
async function changeRoutes(edit: (routes: ProxyRoute[]) => ProxyRoutePatch[] | Promise<ProxyRoutePatch[]>): Promise<ProxyView> {
  for (let tries = 0; tries < 20; tries++) {
    const { routes } = (await readView()).config
    const answer = await panelApi('PATCH', '/api/proxy', { query: { ifRoutes: configTag(routes) }, body: { routes: await edit(routes) } })
    if (answer === null)
      fail(`home-hosted is not running — ${WHY}, so start it with \`${invocation()} up\``)
    if (answer.body.code !== 'ROUTES_CHANGED')
      return answered(answer) as unknown as ProxyView
  }
  fail('the routes keep changing — nothing was saved, so try again')
}

function requireId(raw: unknown, usage: string): string {
  const id = typeof raw === 'string' ? raw.trim() : ''
  if (id.length === 0)
    fail(`which route? \`${invocation()} proxy ${usage}\``)
  return id
}

function existing(routes: readonly ProxyRoute[], id: string): ProxyRoute {
  const found = routes.find(route => route.id === id)
  if (found === undefined)
    fail(`unknown route "${id}" (known: ${routes.length === 0 ? 'none' : routes.map(route => route.id).join(', ')})`)
  return found
}

/** Prints the answer of a write; `applyError` is the engine's, after the settings were saved. */
function report(view: ProxyView, document: Record<string, unknown>, lines: string[], json: boolean): void {
  const { applyError } = view
  if (json)
    printJson({ ...document, ...(applyError === undefined ? {} : { applyError }) })
  else
    process.stdout.write(`${lines.join('\n')}\n`)
  if (applyError === undefined)
    return
  if (!json)
    refusal(`saved, but the proxy engine did not apply it: ${applyError}`)
  process.exitCode = 1
}

const address = (route: ProxyRoute): string => `${route.host}${route.path.length === 0 || route.path.startsWith('/') ? '' : '/'}${route.path}`

function target(route: ProxyRoute): string {
  return route.target === 'panel' ? 'this panel' : route.target === 'external' ? route.url : `${route.workspace}/${route.server}`
}

/** The `ls` table; what is wrong with a route goes on the line under it. With no engine running no certificate is on its way. */
function routeLines({ routes: rows, status: engine }: ProxyView): string[] {
  const certificates = rows.map(row => engine.state !== 'running' || row.certificate?.state === 'off' ? undefined : row.certificate)
  const cells = rows.map(({ route, status }, index) => [route.id, address(route), target(route), status, certificates[index]?.state ?? '—'])
  const header = ['ID', 'HOST', 'TARGET', 'STATE', 'CERTIFICATE']
  const widths = header.map((title, column) => Math.max(title.length, ...cells.map(row => row[column]!.length)))
  const line = (row: string[]): string => row.map((cell, column) => cell.padEnd(widths[column]!)).join('  ').trimEnd()
  return [line(header), ...rows.flatMap((row, index) => {
    const access = accessSummary(row.route.access)
    const notes = [
      ...new Set([
        access === null ? null : `opens for ${access}`,
        row.route.dnsAccount ? `dns-01: ${row.route.dnsAccount}` : null,
        row.route.upstreamSkipVerify === true ? 'upstream TLS verification skipped' : null,
        row.message,
        certificates[index]?.message,
      ]),
    ].filter(note => note !== null && note !== undefined && note.length > 0)
    return [line(cells[index]!), ...notes.map(note => `  ${note}`)]
  })]
}

/** The lines and the document of a route that was just written. */
function reportRoute(verb: string, id: string, view: ProxyView, json: boolean, notes: string[] = []): void {
  const row = view.routes.find(entry => entry.route.id === id)
  if (row === undefined)
    fail(`the panel did not answer with route "${id}" — \`${invocation()} proxy ls\` shows what is stored`)
  report(view, { route: row }, [
    `${green(verb)} ${bold(id)}: ${address(row.route)} → ${target(row.route)}`,
    ...(accessSummary(row.route.access) === null ? [] : [`  opens for ${accessSummary(row.route.access)}`]),
    ...(row.message === null ? [] : [`  ${row.message}`]),
    ...notes,
    ...(view.config.enabled ? [] : [dim(`the reverse proxy is off, so nothing is served yet — \`${invocation()} proxy on\``)]),
  ], json)
}

const routeArgs = {
  host: { type: 'string', description: 'the hostname it answers on, e.g. git.example.com' },
  server: { type: 'string', description: 'forward to this managed server' },
  workspace: { type: 'string', alias: 'w', description: 'with --server: the workspace that owns it' },
  url: { type: 'string', description: 'forward to an address instead, e.g. http://10.0.0.5:8080' },
  panel: { type: 'boolean', description: 'forward to this control panel' },
  path: { type: 'string', description: 'only this path prefix of the host; / is the whole host' },
  tls: { type: 'string', description: 'auto, off or manual' },
  dnsAccount: { type: 'string', description: 'DNS-01 account (<workspace>/<account>, or auto to clear)' },
  upstreamSkipVerify: { type: 'boolean', description: 'skip TLS verification for an https:// upstream (--no-upstream-skip-verify restores it)' },
  signIn: { type: 'boolean', description: 'let in only who signs in with an account that has the apps scope' },
  networks: { type: 'string', description: 'let these addresses or ranges in without a sign-in, e.g. 192.168.1.0/24' },
  open: { type: 'boolean', description: 'take --sign-in and --networks away again: everyone gets in' },
} as const

interface RouteFlags {
  host?: string
  server?: string
  workspace?: string
  url?: string
  panel?: boolean
  path?: string
  tls?: string
  dnsAccount?: string
  upstreamSkipVerify?: boolean
  signIn?: boolean
  networks?: string
  open?: boolean
}

/** An unset shell variable must not clear a field. */
function needsValue(name: string, value: string | undefined): void {
  if (value !== undefined && value.trim().length === 0)
    fail(`--${name} needs a value`)
}

function switchValue(raw: string | undefined, flag: string): boolean | undefined {
  if (raw === undefined)
    return undefined
  if (raw !== 'on' && raw !== 'off')
    fail(`${flag} needs on or off`)
  return raw === 'on'
}

/** The route fields these flags change. `current` is the stored route, for `edit`. */
async function routeChange(flags: RouteFlags, current?: ProxyRoute): Promise<Partial<ProxyRoutePatch>> {
  for (const name of ['host', 'server', 'workspace', 'url', 'path', 'tls', 'networks'] as const)
    needsValue(name, flags[name])
  needsValue('dns-account', flags.dnsAccount)
  const targets = [flags.server === undefined ? '' : '--server', flags.url === undefined ? '' : '--url', flags.panel === true ? '--panel' : ''].filter(Boolean)
  if (targets.length > 1)
    fail(`a route has one target — pick one of ${targets.join(' and ')}`)
  const tls = flags.tls?.trim()
  if (tls !== undefined && tls !== 'auto' && tls !== 'off' && tls !== 'manual')
    fail(`--tls takes auto, off or manual, not "${tls}"`)
  const dnsAccount = flags.dnsAccount?.trim()
  if (dnsAccount !== undefined && dnsAccount !== 'auto' && !/^[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*$/.test(dnsAccount))
    fail(`--dns-account takes <workspace>/<account> or auto, not "${dnsAccount}"`)

  const change: Partial<ProxyRoutePatch> = {
    ...(flags.host === undefined ? {} : { host: flags.host.trim() }),
    ...(flags.path === undefined ? {} : { path: flags.path.trim() === '/' ? '' : flags.path.trim() }),
    ...(tls === undefined ? {} : { tls }),
    ...(dnsAccount === undefined ? {} : { dnsAccount: dnsAccount === 'auto' ? '' : dnsAccount }),
    ...(flags.upstreamSkipVerify === true ? { upstreamSkipVerify: true } : {}),
  }
  if (flags.open === true && (flags.signIn === true || flags.networks !== undefined))
    fail('--open lets everyone in, so it goes with neither --sign-in nor --networks')
  if (flags.signIn === false)
    fail('to take the sign-in away, say who gets in instead: --open for everyone')
  if (flags.open === true)
    change.access = null
  else if (flags.signIn === true || flags.networks !== undefined)
    change.access = { ...current?.access, ...(flags.signIn === true ? { signIn: true } : {}), ...(flags.networks === undefined ? {} : { networks: commaList(flags.networks) }) }
  if (flags.url !== undefined)
    Object.assign(change, { target: 'external', url: flags.url.trim(), workspace: '', server: '' })
  if (flags.panel === true)
    Object.assign(change, { target: 'panel', url: '', workspace: '', server: '' })

  const served = current?.target === 'server' ? current : undefined
  if (flags.workspace !== undefined && flags.server === undefined && (targets.length > 0 || served === undefined))
    fail('--workspace names the workspace of --server, so give both')
  const server = flags.server ?? (flags.workspace === undefined ? undefined : served?.server)
  if (server !== undefined) {
    const ref = parseEntryRef(server, flags.workspace)
    if ('error' in ref)
      fail(ref.error)
    if (server.includes('/'))
      fail(`--server takes a plain id; name the workspace with -w: \`--server ${ref.id} -w ${ref.workspace}\``)
    Object.assign(change, { target: 'server', server: ref.id, workspace: ref.workspace ?? served?.workspace ?? await defaultWorkspace(), url: '' })
  }
  return change
}

async function defaultWorkspace(): Promise<string> {
  const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
  const { workspacesPath } = await import('#src/helpers/paths')
  return readDefaultWorkspaceId(workspacesPath)
}

const listCommand = defineCommand({
  meta: { name: 'ls' },
  args: { json: jsonArg },
  run: async ({ args }) => {
    const view = await readView()
    if (args.json === true)
      return printJson({ enabled: view.config.enabled, state: view.status.state, routes: view.routes })
    if (view.routes.length === 0) {
      process.stdout.write(`${dim(`no routes — \`${invocation()} proxy add <id> --host <hostname> --server <id>\` adds one`)}\n`)
    }
    else {
      const [header, ...lines] = routeLines(view)
      process.stdout.write(`${bold(header!)}\n${lines.join('\n')}\n`)
    }
    if (view.status.state !== 'running')
      process.stdout.write(`${view.config.enabled ? paint('31', `the engine is not running (${view.status.state}), so nothing is served${view.status.lastError === null ? '' : `: ${view.status.lastError}`}`) : dim('the reverse proxy is off, so nothing is served')}\n`)
  },
})

function statusDocument(view: ProxyView): Record<string, unknown> {
  const { enabled, httpPort, httpsPort, email, staging, dns01 } = view.config
  return { enabled, httpPort, httpsPort, email, staging, dns01, status: view.status, engine: view.engine, routes: view.routes.length, certificates: view.certificates.length }
}

function statusLines(view: ProxyView): string[] {
  const { config, engine, status } = view
  const dns01Line = config.dns01.enabled
    ? `on${config.dns01.resolvers.length > 0 ? ` (resolvers: ${config.dns01.resolvers.join(', ')})` : ''}`
    : 'off'
  return [
    `  proxy    ${config.enabled ? `on · ${status.state}` : 'off'}${status.pid === null ? '' : ` · pid ${status.pid}`}`,
    `  engine   ${engine.installed ? `${engine.id} ${engine.version ?? '(version unknown)'}` : `not installed — \`${invocation()} proxy install\``}`,
    `  ports    ${config.httpPort} (http) · ${config.httpsPort} (https)`,
    `  e-mail   ${config.email.length === 0 ? 'none — a public hostname needs one (`proxy on --email <address>`)' : config.email}${config.staging ? ' · staging certificates' : ''}`,
    `  dns-01   ${dns01Line}`,
    `  routes   ${view.routes.length}${view.certificates.length > 0 ? ` · ${view.certificates.length} uploaded cert(s)` : ''}`,
    ...(status.lastError === null ? [] : [`  ${paint('31', 'error')}    ${status.lastError}`]),
  ]
}

const statusCommand = defineCommand({
  meta: { name: 'status' },
  args: { json: jsonArg },
  run: async ({ args }) => {
    const view = await readView()
    if (args.json === true)
      return printJson(statusDocument(view))
    process.stdout.write(`${statusLines(view).join('\n')}\n`)
  },
})

const addCommand = defineCommand({
  meta: { name: 'add' },
  args: { id: { ...idArg, description: 'the new route id (a-z, 0-9, - and _)' }, ...routeArgs, json: jsonArg },
  run: async ({ args }) => {
    const id = requireId(args.id, 'add <id> --host <hostname> --server <id>')
    const change = await routeChange(args)
    if (change.host === undefined)
      fail(`which hostname? \`${invocation()} proxy add ${id} --host <hostname> --server <id>\``)
    if (change.target === undefined)
      fail('where to? Give one of --server <id>, --url <address> or --panel')
    const route = { id, ...change } as ProxyRoutePatch
    reportRoute('added', id, await changeRoutes((routes) => {
      if (routes.some(stored => stored.id === id))
        fail(`route "${id}" already exists — \`${invocation()} proxy edit ${id}\` changes it`)
      return [...routes, route]
    }), args.json === true)
  },
})

const editCommand = defineCommand({
  meta: { name: 'edit' },
  args: { id: idArg, ...routeArgs, json: jsonArg },
  run: async ({ args }) => {
    const id = requireId(args.id, 'edit <id> --host <hostname>')
    if (Object.keys(routeArgs).every(name => args[name as keyof typeof routeArgs] === undefined))
      fail(`nothing to change: pass --host, --server, --url, --panel, --path, --tls, --dns-account, --upstream-skip-verify, --sign-in, --networks or --open — \`${invocation()} proxy edit ${id} --tls off\``)
    let checksAgain = false
    const view = await changeRoutes(async (routes) => {
      const current = existing(routes, id)
      const edited: ProxyRoutePatch = { ...current, ...await routeChange(args, current) }
      if (args.upstreamSkipVerify === false)
        delete edited.upstreamSkipVerify
      // Skipping the check was a decision about the old target unless explicitly asked for on this edit.
      const retargeted = args.upstreamSkipVerify === undefined && current.upstreamSkipVerify === true && target(edited as ProxyRoute) !== target(current)
      if (retargeted)
        delete edited.upstreamSkipVerify
      // The panel's own certificate is never verified.
      checksAgain = retargeted && edited.target !== 'panel'
      return routes.map(route => route.id === id ? edited : route)
    })
    reportRoute('updated', id, view, args.json === true, checksAgain
      ? [`  the target changed, so an https certificate is verified again; pass \`--upstream-skip-verify\` to skip verification for a self-signed upstream`]
      : [])
  },
})

const rmCommand = defineCommand({
  meta: { name: 'rm' },
  args: { id: idArg, yes: { type: 'boolean', alias: 'y', description: 'remove without asking' }, json: jsonArg },
  run: async ({ args }) => {
    const id = requireId(args.id, 'rm <id>')
    const route = existing((await readView()).config.routes, id)
    if (!await confirmed(`remove route ${id}, so ${address(route)} is no longer served`, args.yes === true))
      fail('nothing removed')
    const view = await changeRoutes((routes) => {
      existing(routes, id)
      return routes.filter(stored => stored.id !== id)
    })
    report(view, { ok: true, id }, [`${green('removed')} route ${id}`], args.json === true)
  },
})

function toggleCommand(enabled: boolean) {
  const name = enabled ? 'enable' : 'disable'
  return defineCommand({
    meta: { name },
    args: { id: idArg, json: jsonArg },
    run: async ({ args }) => {
      const id = requireId(args.id, `${name} <id>`)
      const view = await changeRoutes((routes) => {
        existing(routes, id)
        return routes.map(route => route.id === id ? { ...route, enabled } : route)
      })
      reportRoute(`${name}d`, id, view, args.json === true)
    },
  })
}

function readPort(raw: string | undefined, flag: string): number | undefined {
  if (raw === undefined)
    return undefined
  const port = decimalPort(raw)
  if (port === null)
    fail(`${flag} takes a port from 1 to 65535, not "${raw}"`)
  return port
}

const settingsArgs = {
  'email': { type: 'string', description: 'ACME e-mail address (or none to clear)' },
  'http-port': { type: 'string', description: 'the plain HTTP port (default 80)' },
  'https-port': { type: 'string', description: 'the HTTPS port (default 443)' },
  'staging': { type: 'string', description: 'ACME staging endpoint: on or off' },
  'dns01': { type: 'string', description: 'DNS-01 challenges: on or off' },
  'dns01-resolvers': { type: 'string', description: 'comma-separated DNS-01 resolvers, or default to clear' },
  'json': jsonArg,
} as const

function buildSettingsPatch(args: {
  'email'?: string
  'http-port'?: string
  'https-port'?: string
  'staging'?: string
  'dns01'?: string
  'dns01-resolvers'?: string
}): ProxyPatch {
  needsValue('email', args.email)
  needsValue('dns01-resolvers', args['dns01-resolvers'])
  const httpPort = readPort(args['http-port'], '--http-port')
  const httpsPort = readPort(args['https-port'], '--https-port')
  const staging = switchValue(args.staging, '--staging')
  const dns01Enabled = switchValue(args.dns01, '--dns01')
  const resolversRaw = args['dns01-resolvers']?.trim()
  const resolvers = resolversRaw === undefined ? undefined : resolversRaw === 'default' ? [] : commaList(resolversRaw)
  const dns01 = dns01Enabled === undefined && resolvers === undefined
    ? undefined
    : {
        ...(dns01Enabled === undefined ? {} : { enabled: dns01Enabled }),
        ...(resolvers === undefined ? {} : { resolvers }),
      }
  return {
    ...(args.email === undefined ? {} : { email: args.email.trim() === 'none' ? '' : args.email.trim() }),
    ...(httpPort === undefined ? {} : { httpPort }),
    ...(httpsPort === undefined ? {} : { httpsPort }),
    ...(staging === undefined ? {} : { staging }),
    ...(dns01 === undefined ? {} : { dns01 }),
  }
}

const settingsCommand = defineCommand({
  meta: { name: 'settings' },
  args: settingsArgs,
  run: async ({ args }) => {
    const patch = buildSettingsPatch(args)
    if (Object.keys(patch).length === 0)
      fail('pass at least one option: --email, --http-port, --https-port, --staging, --dns01 or --dns01-resolvers')
    const view = await patchProxy(patch)
    report(view, statusDocument(view), statusLines(view), args.json === true)
  },
})

const onCommand = defineCommand({
  meta: { name: 'on' },
  args: settingsArgs,
  run: async ({ args }) => {
    const patch = buildSettingsPatch(args)
    const view = await patchProxy({ enabled: true, ...patch })
    report(view, statusDocument(view), [`${green('on')} — the reverse proxy is ${view.status.state}, ports ${view.config.httpPort} and ${view.config.httpsPort}`], args.json === true)
  },
})

const offCommand = defineCommand({
  meta: { name: 'off' },
  args: { json: jsonArg },
  run: async ({ args }) => {
    const view = await patchProxy({ enabled: false })
    report(view, statusDocument(view), [`${green('off')} — no route is served; they stay configured`], args.json === true)
  },
})

const applyCommand = defineCommand({
  meta: { name: 'apply' },
  args: { json: jsonArg },
  run: async ({ args }) => {
    const view = await requirePanelApi('POST', '/api/proxy/apply', { why: WHY }) as unknown as ProxyView
    report(view, statusDocument(view), [`${green('applied')} — proxy configuration reloaded (${view.status.state})`], args.json === true)
  },
})

const revertCommand = defineCommand({
  meta: { name: 'revert' },
  args: { yes: { type: 'boolean', alias: 'y', description: 'revert without asking' }, json: jsonArg },
  run: async ({ args }) => {
    if (!await confirmed('revert the running proxy engine to its previous applied configuration', args.yes === true))
      fail('nothing reverted')
    const view = await requirePanelApi('POST', '/api/proxy/revert', { why: WHY }) as unknown as ProxyView
    report(view, statusDocument(view), [`${green('reverted')} — engine restored to previous configuration (${view.status.state})`], args.json === true)
  },
})

const retryCertCommand = defineCommand({
  meta: { name: 'retry-cert' },
  args: { id: idArg, json: jsonArg },
  run: async ({ args }) => {
    const id = requireId(args.id, 'retry-cert <id>')
    const view = await requirePanelApi('POST', `/api/proxy/routes/${encodeURIComponent(id)}/retry-certificate`, { why: WHY }) as unknown as ProxyView
    reportRoute('retried certificate for', id, view, args.json === true)
  },
})

const certLsCommand = defineCommand({
  meta: { name: 'ls' },
  args: { json: jsonArg },
  run: async ({ args }) => {
    const view = await readView()
    if (args.json === true)
      return printJson({ certificates: view.certificates })
    if (view.certificates.length === 0) {
      process.stdout.write(`${dim(`no uploaded certificates — \`${invocation()} proxy cert set <id> --cert <pem> --key <pem>\``)}\n`)
      return
    }
    for (const cert of view.certificates) {
      const expiry = cert.daysRemaining !== null ? `${cert.daysRemaining}d left` : cert.error ?? 'unread'
      const hosts = cert.hosts.length > 0 ? cert.hosts.join(', ') : '(no hosts)'
      process.stdout.write(`${bold(cert.id)}${cert.label ? ` (${cert.label})` : ''} — ${hosts} · ${expiry}${cert.used ? '' : dim(' · unused')}\n`)
    }
  },
})

const certSetCommand = defineCommand({
  meta: { name: 'set' },
  args: {
    id: { type: 'positional', required: false, description: 'the certificate id' },
    cert: { type: 'string', description: 'path to the PEM certificate file' },
    key: { type: 'string', description: 'path to the PEM private key file' },
    label: { type: 'string', description: 'optional human label' },
    json: jsonArg,
  },
  run: async ({ args }) => {
    const id = typeof args.id === 'string' ? args.id.trim() : ''
    if (id.length === 0 || !CERT_ID_PATTERN.test(id))
      fail(`which certificate id? \`${invocation()} proxy cert set <id> --cert <path> --key <path>\``)
    const certificate = readPemFile(args.cert, '--cert')
    const privateKey = readPemFile(args.key, '--key')
    const view = await requirePanelApi('PUT', `/api/proxy/certificates/${encodeURIComponent(id)}`, {
      why: WHY,
      body: { label: args.label?.trim() ?? '', certificate, privateKey },
    }) as unknown as ProxyView
    report(view, { certificates: view.certificates }, [`${green('saved')} certificate ${bold(id)}`], args.json === true)
  },
})

const certRmCommand = defineCommand({
  meta: { name: 'rm' },
  args: {
    id: { type: 'positional', required: false, description: 'the certificate id' },
    yes: { type: 'boolean', alias: 'y', description: 'remove without asking' },
    json: jsonArg,
  },
  run: async ({ args }) => {
    const id = typeof args.id === 'string' ? args.id.trim() : ''
    if (id.length === 0 || !CERT_ID_PATTERN.test(id))
      fail(`which certificate id? \`${invocation()} proxy cert rm <id>\``)
    if (!await confirmed(`remove uploaded proxy certificate ${id}`, args.yes === true))
      fail('nothing removed')
    const view = await requirePanelApi('DELETE', `/api/proxy/certificates/${encodeURIComponent(id)}`, { why: WHY }) as unknown as ProxyView
    report(view, { ok: true, id, certificates: view.certificates }, [`${green('removed')} certificate ${bold(id)}`], args.json === true)
  },
})

const CERT_SUBCOMMANDS = { ls: certLsCommand, set: certSetCommand, rm: certRmCommand }

const certCommand = defineCommand({
  meta: { name: 'cert' },
  args: { command: { type: 'positional', required: false } },
  subCommands: CERT_SUBCOMMANDS,
  run({ args }) {
    if (!Object.hasOwn(CERT_SUBCOMMANDS, String(args.command ?? '')))
      fail(`use \`${invocation()} proxy cert ${Object.keys(CERT_SUBCOMMANDS).join('|')}\``)
  },
})

/** A downloaded engine is a new file, so it has none of the file capabilities the old one was given. */
function setcapLines(view: ProxyView): string[] {
  if (process.platform !== 'linux' || view.engine.path === null || Math.min(view.config.httpPort, view.config.httpsPort) >= 1024)
    return []
  return [
    `${paint('33', 'note')} the new file has no permission for ports below 1024 yet, even if the old one did:`,
    `  sudo setcap 'cap_net_bind_service=+ep' ${shellQuote(view.engine.path)}`,
    `  ${invocation()} proxy on`,
  ]
}

const installCommand = defineCommand({
  meta: { name: 'install' },
  args: { tag: { type: 'string', description: 'a release, e.g. 2.10.0 (default: the current one)' }, json: jsonArg },
  run: async ({ args }) => {
    if (args.json !== true)
      process.stderr.write(`${dim('downloading the engine…')}\n`)
    const view = await requirePanelApi('POST', '/api/proxy/engine', { body: { version: args.tag?.trim() ?? '' }, why: WHY, timeoutMs: INSTALL_TIMEOUT_MS }) as unknown as ProxyView
    report(view, statusDocument(view), [`${green('installed')} ${view.engine.id} ${view.engine.version ?? ''}`.trimEnd(), ...setcapLines(view)], args.json === true)
  },
})

const SUBCOMMANDS = {
  'ls': listCommand,
  'add': addCommand,
  'edit': editCommand,
  'rm': rmCommand,
  'enable': toggleCommand(true),
  'disable': toggleCommand(false),
  'on': onCommand,
  'off': offCommand,
  'settings': settingsCommand,
  'status': statusCommand,
  'apply': applyCommand,
  'revert': revertCommand,
  'retry-cert': retryCertCommand,
  'cert': certCommand,
  'install': installCommand,
}

export const proxyCommand = defineCommand({
  meta: { name: 'proxy' },
  args: { command: { type: 'positional', required: false } },
  subCommands: SUBCOMMANDS,
  run({ args }) {
    if (!Object.hasOwn(SUBCOMMANDS, String(args.command ?? '')))
      fail(`use \`${invocation()} proxy ${Object.keys(SUBCOMMANDS).join('|')}\``)
  },
})
