import { expect, it } from 'vitest'
import { makeFixture } from '../api/fixture'
import { cliPanelFixture } from '../support/cli-panel-fixture'
import { serveApp } from '../support/serve-app'

const { runCliWithInput, servers, writeRuntime } = await cliPanelFixture()

it('configures a workspace without exposing credentials or contacting a real provider', async () => {
  const fixture = await makeFixture({
    workspaces: [{ id: 'media' }],
    ddnsFetch: async url => url.includes('ipify.org') ? new Response('93.184.216.7') : new Response('offline', { status: 503 }),
  })
  try {
    writeRuntime(await serveApp(fixture.app, servers))
    const run = (args: string[], input?: string) => runCliWithInput(['ddns', ...args, '-w', 'media', '--json'], input)
    const ok = async (args: string[], input?: string) => {
      const result = await run(args, input)
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout + result.stderr).not.toContain('private-value')
      return JSON.parse(result.stdout)
    }
    await ok(['account', 'cf', '--provider', 'cloudflare'])
    const invalid = await run(['credentials', 'cf', '--stdin'], 'private-value')
    expect(invalid.status).toBe(1)
    expect(invalid.stdout + invalid.stderr).not.toContain('private-value')
    const saved = await ok(['credentials', 'cf', '--stdin'], '{"apiToken":"private-value"}')
    expect(saved.credentials).toEqual(['cf'])
    await ok(['add', 'hello.example.org', '--account', 'cf'])
    expect((await run(['add', 'hello.example.org', '--account', 'cf'])).status).toBe(1)
    await ok(['on'])
    expect((await ok(['status'])).config).toMatchObject({ enabled: true, domains: [{ host: 'hello.example.org', account: 'cf', types: ['A'] }] })
    await ok(['off'])
    expect(fixture.store.ddns.accounts).toEqual([])
  }
  finally {
    await fixture.cleanup()
  }
}, 30000)

it('manages IPv6, dual-stack records and independent rows for one hostname', async () => {
  const fixture = await makeFixture({ ddnsFetch: async () => new Response('offline', { status: 503 }) })
  try {
    writeRuntime(await serveApp(fixture.app, servers))
    const run = (...args: string[]) => runCliWithInput(['ddns', ...args, '--json'])
    const ok = async (...args: string[]) => {
      const result = await run(...args)
      expect(result.status, result.stderr).toBe(0)
      return JSON.parse(result.stdout).config
    }
    const host = 'demo.example.org'
    await ok('account', 'cf', '--provider', 'cloudflare', '--label', 'Home')
    fixture.secrets.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'fake' })
    const add = ['add', host, '--account', 'cf']
    expect((await run(...add, '--types', 'AAAA')).stderr).toContain('--ipv6 on')
    expect((await run('settings', '--interval', '60.5')).status).toBe(1)
    const settings = await ok('settings', '--ipv6', 'on', '--ipv6-url', 'https://example.org/ip', '--interval', '120', '--ttl', '300')
    expect(settings).toMatchObject({ intervalMs: 120000, ttl: 300, ipv6: { enabled: true, url: 'https://example.org/ip' }, accounts: [{ label: 'Home' }] })
    await ok(...add, '--types', 'AAAA', '--zone', 'example.org', '--proxied', 'on', '--ttl', '120')
    await ok(...add)
    expect((await run('rm', host, '--yes')).stderr).toContain('--match')
    expect((await run('edit', host, '--enabled', 'off')).status).toBe(1)
    expect((await run('rm', host, '--match', 'A')).status).toBe(1)
    const after = await ok('rm', host, '--match', 'A', '--yes')
    expect(after.domains).toMatchObject([{ host, types: ['AAAA'], zone: 'example.org', proxied: true, ttl: 120 }])
    const dual = await ok('edit', host, '--types', 'A,AAAA', '--ttl', 'default', '--zone', 'auto', '--proxied', 'off', '--enabled', 'off')
    expect(dual.domains).toEqual([{ host, types: ['A', 'AAAA'], account: 'cf', enabled: false, proxied: false }])
    expect((await run('rm', host, '--match', 'A', '--yes')).stderr).toContain('both A and AAAA')
    expect((await run('rm-account', 'cf', '--yes')).status).toBe(1)
    expect((await ok('settings', '--ipv6-url', 'default', '--ipv4', 'off')).ipv6.url).toBe('')
    await ok('rm', host, '--yes')
    await ok('rm-account', 'cf', '--yes')
    expect(fixture.secrets.ddnsAccountIds).toEqual([])
  }
  finally {
    await fixture.cleanup()
  }
}, 60000)

it('publishes the detected IPv6 address only after confirming a manual pass', async () => {
  const writes: unknown[] = []
  const fixture = await makeFixture({
    ddnsFetch: async (url, init) => {
      if (url === 'https://example.org/v6')
        return new Response('2606:4700:4700::1111')
      if (url.includes('/zones?name='))
        return Response.json({ success: true, result: [{ name: 'example.org', id: 'zone' }] })
      if (init?.method === 'POST') {
        writes.push(JSON.parse(String(init.body)))
        return Response.json({ success: true, result: { id: 'record' } })
      }
      return Response.json({ success: true, result: [] })
    },
  })
  try {
    writeRuntime(await serveApp(fixture.app, servers))
    const run = (...args: string[]) => runCliWithInput(['ddns', ...args, '--json'])
    expect((await run('account', 'cf', '--provider', 'cloudflare')).status).toBe(0)
    fixture.secrets.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'fake' })
    expect((await run('settings', '--ipv6', 'on', '--ipv6-url', 'https://example.org/v6', '--ipv4', 'off')).status).toBe(0)
    expect((await run('add', 'home.example.org', '--account', 'cf', '--types', 'AAAA')).status).toBe(0)
    expect((await run('check')).status).toBe(1)
    expect(writes).toEqual([])
    const checked = await run('check', '--yes')
    expect(checked.status, checked.stdout + checked.stderr).toBe(0)
    expect(writes).toMatchObject([{ name: 'home.example.org', type: 'AAAA', content: '2606:4700:4700::1111' }])
    expect((await run('clear-credentials', 'cf', '--yes')).status).toBe(0)
    expect(fixture.secrets.ddnsAccountIds).toEqual([])
    expect(fixture.store.ddns.accounts).toHaveLength(1)
    expect((await run('check', '--yes')).status).toBe(1)
  }
  finally {
    await fixture.cleanup()
  }
}, 30000)
