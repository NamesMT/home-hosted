/**
 * `proxy` — the reverse proxy's routes and engine, through the running panel's API: its validation,
 * exposure check and refusals are the route's own. Without a panel every subcommand is refused.
 *
 * A write the panel saved but the engine did not apply (`applyError`) says so and exits 1.
 */
import type { ProxyPatch, ProxyRoute, ProxyRoutePatch, ProxyView } from '#src/shared/contracts'
import process from 'node:process'
import { defineCommand } from 'citty'
import { parseEntryRef } from '#src/cli/entry-ref'
import { bold, confirmed, dim, fail, green, invocation, paint, printJson, refusal } from '#src/cli/io'
import { answered, panelApi, requirePanelApi } from '#src/cli/panel-api'
import { commaList, decimalPort } from '#src/cli/values'
import { routesTag } from '#src/helpers/routes-tag'
import { shellQuote } from '#src/helpers/shell'
import { accessSummary } from '#src/shared/proxy-access'

const WHY = 'the panel owns the routes and the engine'
const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const
const idArg = { type: 'positional', required: false, description: 'the route id, from `proxy ls`' } as const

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
    const answer = await panelApi('PATCH', '/api/proxy', { query: { ifRoutes: routesTag(routes) }, body: { routes: await edit(routes) } })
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
    const notes = [...new Set([access === null ? null : `opens for ${access}`, row.message, certificates[index]?.message])].filter(note => note !== null && note !== undefined && note.length > 0)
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
  signIn: { type: 'boolean', description: 'let in only who signs in with an account that has the apps scope' },
  networks: { type: 'string', description: 'let these addresses or ranges in without a sign-in, e.g. 192.168.1.0/24' },
  open: { type: 'boolean', description: 'take --sign-in and --networks away again: everyone gets in' },
} as const

interface RouteFlags { host?: string, server?: string, workspace?: string, url?: string, panel?: boolean, path?: string, tls?: string, signIn?: boolean, networks?: string, open?: boolean }

/** An unset shell variable must not clear a field. */
function needsValue(name: string, value: string | undefined): void {
  if (value !== undefined && value.trim().length === 0)
    fail(`--${name} needs a value`)
}

/** The route fields these flags change. `current` is the stored route, for `edit`. */
async function routeChange(flags: RouteFlags, current?: ProxyRoute): Promise<Partial<ProxyRoutePatch>> {
  for (const name of ['host', 'server', 'workspace', 'url', 'path', 'tls', 'networks'] as const)
    needsValue(name, flags[name])
  const targets = [flags.server === undefined ? '' : '--server', flags.url === undefined ? '' : '--url', flags.panel === true ? '--panel' : ''].filter(Boolean)
  if (targets.length > 1)
    fail(`a route has one target — pick one of ${targets.join(' and ')}`)
  const tls = flags.tls?.trim()
  if (tls !== undefined && tls !== 'auto' && tls !== 'off' && tls !== 'manual')
    fail(`--tls takes auto, off or manual, not "${tls}"`)
  const change: Partial<ProxyRoutePatch> = {
    ...(flags.host === undefined ? {} : { host: flags.host.trim() }),
    ...(flags.path === undefined ? {} : { path: flags.path.trim() === '/' ? '' : flags.path.trim() }),
    ...(tls === undefined ? {} : { tls }),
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
  const { enabled, httpPort, httpsPort, email, staging } = view.config
  return { enabled, httpPort, httpsPort, email, staging, status: view.status, engine: view.engine, routes: view.routes.length }
}

function statusLines(view: ProxyView): string[] {
  const { config, engine, status } = view
  return [
    `  proxy    ${config.enabled ? `on · ${status.state}` : 'off'}${status.pid === null ? '' : ` · pid ${status.pid}`}`,
    `  engine   ${engine.installed ? `${engine.id} ${engine.version ?? '(version unknown)'}` : `not installed — \`${invocation()} proxy install\``}`,
    `  ports    ${config.httpPort} (http) · ${config.httpsPort} (https)`,
    `  e-mail   ${config.email.length === 0 ? 'none — a public hostname needs one (`proxy on --email <address>`)' : config.email}${config.staging ? ' · staging certificates' : ''}`,
    `  routes   ${view.routes.length}`,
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
      fail(`nothing to change: pass --host, --server, --url, --panel, --path, --tls, --sign-in, --networks or --open — \`${invocation()} proxy edit ${id} --tls off\``)
    let checksAgain = false
    const view = await changeRoutes(async (routes) => {
      const current = existing(routes, id)
      const edited = { ...current, ...await routeChange(args, current) }
      // Skipping the check was a decision about the old target, and no flag here shows or clears it.
      const retargeted = current.upstreamSkipVerify === true && target(edited as ProxyRoute) !== target(current)
      if (retargeted)
        delete edited.upstreamSkipVerify
      // The panel's own certificate is never verified.
      checksAgain = retargeted && edited.target !== 'panel'
      return routes.map(route => route.id === id ? edited : route)
    })
    reportRoute('updated', id, view, args.json === true, checksAgain
      ? ['  the target changed, so an https certificate is verified again; a self-signed one needs `upstreamSkipVerify`, set in the UI or the API']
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

const onCommand = defineCommand({
  meta: { name: 'on' },
  args: {
    'email': { type: 'string', description: 'the address the certificate authority knows you by; a public hostname needs one' },
    'http-port': { type: 'string', description: 'the plain HTTP port (default 80)' },
    'https-port': { type: 'string', description: 'the HTTPS port (default 443)' },
    'json': jsonArg,
  },
  run: async ({ args }) => {
    needsValue('email', args.email)
    const httpPort = readPort(args['http-port'], '--http-port')
    const httpsPort = readPort(args['https-port'], '--https-port')
    const view = await patchProxy({
      enabled: true,
      ...(args.email === undefined ? {} : { email: args.email.trim() }),
      ...(httpPort === undefined ? {} : { httpPort }),
      ...(httpsPort === undefined ? {} : { httpsPort }),
    })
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
  ls: listCommand,
  add: addCommand,
  edit: editCommand,
  rm: rmCommand,
  enable: toggleCommand(true),
  disable: toggleCommand(false),
  on: onCommand,
  off: offCommand,
  status: statusCommand,
  install: installCommand,
}

export const proxyCommand = defineCommand({
  meta: { name: 'proxy' },
  args: { command: { type: 'positional', required: false } },
  subCommands: SUBCOMMANDS,
  run({ args }) {
    if (!(String(args.command ?? '') in SUBCOMMANDS))
      fail(`use \`${invocation()} proxy ${Object.keys(SUBCOMMANDS).join('|')}\``)
  },
})
