import type { Fixture } from '../api/fixture'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFixture } from '../api/fixture'
import { cliPanelFixture } from '../support/cli-panel-fixture'
import { serveApp } from '../support/serve-app'

const { runCli, servers, writeRuntime } = await cliPanelFixture()

const fixtures: Fixture[] = []
afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

const NAS = { id: 'nas', host: 'nas.lan', target: 'external', url: 'http://10.0.0.5:8080', upstreamSkipVerify: true } as const

/** The real proxy routes behind the CLI's channel, holding one route. */
async function panel(before?: Parameters<typeof serveApp>[2]): Promise<Fixture> {
  const created = await makeFixture()
  fixtures.push(created)
  created.proxy.update({ routes: [NAS] })
  writeRuntime(await serveApp(created.app, servers, before))
  return created
}

describe('proxy routes', () => {
  it('routes a public hostname to the default workspace on unprivileged ports', async () => {
    const { proxy } = await panel()
    vi.spyOn(proxy, 'start').mockResolvedValue(undefined)
    const server = await runCli(['add', 'hello', '--port', '4000', '--autostart', '--', 'node'])
    expect(server.status, server.stderr).toBe(0)
    const on = await runCli(['proxy', 'on', '--email', 'you@example.org', '--http-port', '4480', '--https-port', '4443'])
    expect(on.status, on.stderr).toBe(0)
    const add = await runCli(['proxy', 'add', 'hello', '--host', 'hello.example.org', '--server', 'hello'])
    expect(add.status, add.stderr).toBe(0)
    expect(proxy.config.routes).toMatchObject([NAS, { id: 'hello', workspace: 'default', server: 'hello', host: 'hello.example.org', enabled: true }])
    expect((await runCli(['proxy', 'rm', 'hello', '--yes'])).status).toBe(0)
    expect(proxy.config.enabled).toBe(true)
  })

  it('keeps every route of several changes at once', async () => {
    const { proxy } = await panel()
    const runs = await Promise.all(['a', 'b', 'c', 'd'].map(id => runCli(['proxy', 'add', id, '--host', `${id}.lan`, '--url', 'http://10.0.0.6'])))
    expect(runs.map(run => run.status), runs.map(run => run.stderr).join()).toEqual([0, 0, 0, 0])
    expect(proxy.config.routes.map(route => route.id).sort()).toEqual(['a', 'b', 'c', 'd', 'nas'])
  })

  it('refuses a misspelt ifRoutes instead of ignoring it', async () => {
    const { app } = await panel()
    const patch = (query: string) => app.request(`/api/proxy?${query}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"routes":[]}' })
    expect((await patch('ifRoute=x')).status).toBe(400)
    expect(await (await patch('ifRoutes=x')).json()).toMatchObject({ code: 'ROUTES_CHANGED' })
  })

  it('guards a route with --sign-in and --networks, adds to a rule it has, and opens it with --open', async () => {
    const { proxy } = await panel()
    const edit = async (...flags: string[]) => await runCli(['proxy', 'edit', 'nas', ...flags])
    expect((await edit('--sign-in')).stdout).toContain('opens for signed-in accounts')
    expect((await edit('--networks', '192.168.1.0/24, 10.0.0.1')).status).toBe(0)
    expect(proxy.config.routes[0]!.access).toEqual({ signIn: true, networks: ['192.168.1.0/24', '10.0.0.1'] })
    expect((await edit('--open', '--sign-in')).status).toBe(1)
    expect((await edit('--no-sign-in')).status).toBe(1)
    expect((await edit('--open')).status).toBe(0)
    expect(proxy.config.routes[0]).not.toHaveProperty('access')
  })

  it('refuses an empty path, and takes / for the whole host', async () => {
    const { proxy } = await panel()
    proxy.update({ routes: [{ ...NAS, path: 'admin' }] })
    expect((await runCli(['proxy', 'edit', 'nas', '--path', ''])).stderr).toContain('--path needs a value')
    expect(proxy.config.routes[0]!.path).toBe('admin')
    expect((await runCli(['proxy', 'edit', 'nas', '--path', '/'])).status).toBe(0)
    expect(proxy.config.routes[0]!.path).toBe('')
  })

  it('adds one beside the stored ones, and lists it with its target and state', async () => {
    const { proxy } = await panel()
    const added = await runCli(['proxy', 'add', 'app', '--host', 'app.lan', '--server', 'web', '-w', 'media', '--path', 'x', '--tls', 'off'])
    expect(added.status, added.stderr).toBe(0)
    expect(added.stdout).toContain('app.lan/x → media/web')
    expect(added.stdout, 'saved, but nothing is served while the proxy is off').toContain('proxy on')
    expect(proxy.config.routes).toMatchObject([NAS, { id: 'app', host: 'app.lan', target: 'server', server: 'web', workspace: 'media', path: 'x', tls: 'off', enabled: true }])

    const listed = await runCli(['proxy', 'ls'])
    expect(listed.stdout).toMatch(/^nas +nas\.lan +http:\/\/10\.0\.0\.5:8080 +ok/m)
    const json = JSON.parse((await runCli(['proxy', 'ls', '--json'])).stdout) as { enabled: boolean, routes: Array<{ route: { id: string }, certificate: { state: string } }> }
    expect(json.enabled).toBe(false)
    expect(json.routes.map(row => [row.route.id, row.certificate.state])).toEqual([['nas', 'pending'], ['app', 'off']])
  })

  it('takes the default workspace, and prints the panel\'s own refusal', async () => {
    const { proxy } = await panel()
    expect((await runCli(['proxy', 'add', 'app', '--host', 'app.lan', '--server', 'web'])).status).toBe(0)
    expect(proxy.config.routes[1]).toMatchObject({ workspace: 'default', server: 'web' })

    const refused = await runCli(['proxy', 'add', 'pub', '--host', 'git.example.com', '--server', 'web', '--json'])
    expect(refused.status).toBe(1)
    expect(refused.stdout).toBe('')
    expect(refused.stderr).toContain('ACME account e-mail')
    expect(proxy.config.routes).toHaveLength(2)
  })

  it('changes only the fields named, and clears the old target with a new one', async () => {
    const { proxy } = await panel()
    expect((await runCli(['proxy', 'edit', 'nas', '--host', 'box.lan'])).status).toBe(0)
    expect(proxy.config.routes).toMatchObject([{ ...NAS, host: 'box.lan' }])

    expect((await runCli(['proxy', 'edit', 'nas', '--server', 'web', '-w', 'media'])).status).toBe(0)
    expect(proxy.config.routes[0]).toMatchObject({ target: 'server', server: 'web', workspace: 'media', url: '' })
    // The workspace it has is kept: `--server` alone must not move the route to the default one.
    expect((await runCli(['proxy', 'edit', 'nas', '--server', 'api'])).status).toBe(0)
    expect(proxy.config.routes[0]).toMatchObject({ server: 'api', workspace: 'media' })
  })

  it('checks the certificate of a new target again, and says so', async () => {
    const { proxy } = await panel()
    const same = await runCli(['proxy', 'edit', 'nas', '--url', NAS.url, '--path', '/x'])
    expect(same.stdout).not.toContain('certificate')
    expect(proxy.config.routes[0]).toMatchObject({ upstreamSkipVerify: true })

    const moved = await runCli(['proxy', 'edit', 'nas', '--url', 'https://other.lan'])
    expect(moved.status, moved.stderr).toBe(0)
    expect(moved.stdout).toContain('certificate is verified again')
    expect(proxy.config.routes[0]).not.toHaveProperty('upstreamSkipVerify')
  })

  it('switches one off and on, and removes it only when confirmed', async () => {
    const { proxy } = await panel()
    expect((await runCli(['proxy', 'disable', 'nas'])).status).toBe(0)
    expect(proxy.config.routes[0]!.enabled).toBe(false)
    expect((await runCli(['proxy', 'enable', 'nas'])).status).toBe(0)
    expect(proxy.config.routes[0]!.enabled).toBe(true)

    const asked = await runCli(['proxy', 'rm', 'nas'])
    expect(asked.status).toBe(1)
    expect(asked.stderr).toContain('--yes')
    expect(proxy.config.routes).toHaveLength(1)
    const removed = await runCli(['proxy', 'rm', 'nas', '--yes', '--json'])
    expect(JSON.parse(removed.stdout)).toEqual({ ok: true, id: 'nas' })
    expect(proxy.config.routes).toEqual([])
  })

  it('keeps a route someone added since the command first looked', async () => {
    let reads = 0
    const fixture = await panel((method) => {
      // `rm` reads once to ask, and again for the write.
      if (method === 'GET' && ++reads === 2)
        fixture.proxy.update({ routes: [...fixture.proxy.config.routes, { id: 'late', host: 'late.lan', target: 'panel' }] })
      return undefined
    })
    expect((await runCli(['proxy', 'rm', 'nas', '--yes'])).status).toBe(0)
    expect(reads).toBe(2)
    expect(fixture.proxy.config.routes.map(route => route.id)).toEqual(['late'])
  })

  it.each([
    [['add', 'x', '--host', 'x.lan'], 'where to'],
    [['add', 'x', '--host', 'x.lan', '--panel', '--url', 'http://a'], 'one target'],
    [['add', 'nas', '--host', 'x.lan', '--panel'], 'already exists'],
    [['add', 'x', '--host', 'x.lan', '--server', 'media/web'], '--server web -w media'],
    [['edit', 'nas'], 'nothing to change'],
    [['edit', 'nas', '--host', ''], '--host needs a value'],
    [['edit', 'nas', '-w', 'media'], 'give both'],
    [['disable', 'ghost'], 'known: nas'],
    [['disable', ''], 'which route'],
  ])('refuses %j and writes nothing', async (args, reason) => {
    const { proxy } = await panel()
    const result = await runCli(['proxy', ...args])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(reason)
    expect(proxy.config.routes).toMatchObject([NAS])
  })
})

describe('the proxy itself', () => {
  it('reports a change the engine did not apply, and exits 1', async () => {
    const { proxy } = await panel()
    expect((await runCli(['proxy', 'on', '--email', ''])).stderr).toContain('--email needs a value')
    const on = await runCli(['proxy', 'on', '--email', 'me@example.com', '--http-port', '4480', '--https-port', '4443'])
    expect(on.status).toBe(1)
    expect(on.stderr).toMatch(/saved, but the proxy engine did not apply it: .*not installed/)
    expect(proxy.config).toMatchObject({ enabled: true, email: 'me@example.com', httpPort: 4480, httpsPort: 4443 })

    const json = await runCli(['proxy', 'edit', 'nas', '--host', 'box.lan', '--json'])
    expect(json.status).toBe(1)
    expect(json.stderr).toBe('')
    expect(JSON.parse(json.stdout)).toMatchObject({ route: { route: { host: 'box.lan' } }, applyError: expect.stringContaining('not installed') })

    const off = await runCli(['proxy', 'off'])
    expect(off.status, off.stderr).toBe(0)
    expect(proxy.config.enabled).toBe(false)
  })

  it('says how the engine stands', async () => {
    await panel()
    expect((await runCli(['proxy', 'status'])).stdout).toMatch(/engine +not installed/)
    expect(JSON.parse((await runCli(['proxy', 'status', '--json'])).stdout)).toMatchObject({ enabled: false, httpPort: 80, engine: { installed: false }, status: { state: 'off' }, routes: 1 })
  })

  it('says a new engine needs its port permission again', async () => {
    const seen: string[] = []
    const fixture = await panel((method, path) => {
      if (method !== 'POST')
        return undefined
      seen.push(path)
      return { ...fixture.proxy.view(), engine: { id: 'caddy', installed: true, version: '2.10.0', source: 'downloaded', path: '/x/hh-caddy', bytes: 1, error: null } }
    })
    const result = await runCli(['proxy', 'install'])
    expect(result.status, result.stderr).toBe(0)
    expect(seen).toEqual(['/_hh/api/proxy/engine'])
    expect(result.stdout).toContain('caddy 2.10.0')
    expect(result.stdout.includes('setcap')).toBe(process.platform === 'linux')
  })

  it('needs a running panel', async () => {
    const result = await runCli(['proxy', 'ls'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('is not running')
  })
})
