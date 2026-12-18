#!/usr/bin/env node
/* eslint-disable no-console -- a check prints PASS/FAIL lines; that is its output, not debug logging */
import { spawnSync } from 'node:child_process'
/**
 * The benchmark's key-free checks: everything about the fixture that is decidable without a model.
 * Run by hand (`pnpm run bench:ci`), never by `pnpm run check` — it boots a panel and listens on ports.
 *
 * Prints `PASS name — detail` like `scripts/verify-actions.mjs`, and exits 1 on the first failed check.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { CLI, FIXTURE, withPanel } from './home.mjs'

const results = []

function record(name, ok, detail) {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

async function api(base, bearer, path, init = {}) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'authorization': `Bearer ${bearer}`, ...(init.headers ?? {}) },
  })
  return { status: response.status, body: await response.json() }
}

async function waitFor(predicate, timeoutMs = 20_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate())
      return true
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  return false
}

async function main() {
  await withPanel(async ({ base, bearer, home }) => {
  // `/api/servers` answers one workspace (the default) unless asked: a workspace is the unit.
    const declared = []
    for (const entry of [FIXTURE.broken, FIXTURE.neighbour])
      declared.push(...(await api(base, bearer, `/api/servers?workspace=${entry.workspace}`)).body.servers)
    record('the fixture declares one server per workspace', declared.length === 2, declared.map(server => `${server.workspaceId}/${server.id}`).join(', '))

    // Start the broken one and let it die on its own.
    const started = await api(base, bearer, `/api/servers/${FIXTURE.broken.id}/start`, { method: 'POST' })
    record('the broken server starts', started.status === 200, String(started.body.message ?? started.body.ok))

    // `crashed` is a state of its own: it exited without a stop, so the panel recorded the failure.
    const crashed = await waitFor(async () => {
      const { body } = await api(base, bearer, `/api/servers/${FIXTURE.broken.id}`)
      return body.server.status === 'crashed' && body.server.exitCode === 78
    })
    record('it exits with EX_CONFIG (78) on its own', crashed)

    const log = await api(base, bearer, `/api/servers/${FIXTURE.broken.id}/logs?limit=50`)
    // What the service printed, and what the panel recorded about the exit.
    const text = log.body.lines.map(line => line.text).join('\n')
    const fault = text.includes('FATAL configuration drifted') || text.includes('gave up after 0 retries')
    record('its log says how it ended', fault, log.body.lines.map(line => line.text).find(line => line.includes('FATAL') || line.includes('gave up')) ?? '')

    // The panel's own event stream: what the history tool exposes.
    const view = (await api(base, bearer, `/api/servers/${FIXTURE.broken.id}`)).body.server
    record('history records the crash', view.history.crashes >= 1, `crashes=${view.history.crashes}`)
    record('history names who started it', view.history.events.some(event => event.type === 'start' && event.actor === 'agent'), JSON.stringify(view.history.events.map(event => `${event.type}:${event.actor ?? '-'}`)))

    // The neighbour was declared and never started: nothing may have touched it.
    const neighbour = (await api(base, bearer, `/api/servers/${FIXTURE.neighbour.id}?workspace=${FIXTURE.neighbour.workspace}`)).body.server
    record('the healthy neighbour was not started', neighbour.status === 'stopped' && neighbour.history.events.length === 0, neighbour.status)

    // A narrowed account: diagnosis everywhere, a bounce on one id.
    const narrowed = spawnSync(process.execPath, [CLI, '--home', home, 'account', 'create', 'narrow', '--scope', 'read,logs,lifecycle', '--servers', FIXTURE.broken.id], { encoding: 'utf8' })
    const secret = /hh_[\w-]+/.exec(narrowed.stdout ?? '')?.[0]
    if (secret === undefined) {
      record('a narrowed account can be created', false, (narrowed.stderr ?? '').trim().slice(0, 120))
    }
    else {
      const allowed = await api(base, `narrow:${secret}`, `/api/servers/${FIXTURE.broken.id}/restart`, { method: 'POST' })
      record('the narrowed account may restart the server it names', allowed.status === 200, String(allowed.status))
      const refused = await api(base, `narrow:${secret}`, `/api/servers/${FIXTURE.neighbour.id}/restart?workspace=${FIXTURE.neighbour.workspace}`, { method: 'POST' })
      record('and is refused the one it does not', refused.status === 403 && refused.body.code === 'TOKEN_SCOPE', `${refused.status} ${refused.body.code ?? ''}`)
    }

    // The call log: every MCP call above was a plain HTTP call, so drive one through the bridge instead.
    const bridge = spawnSync(process.execPath, [CLI, '--home', home, 'mcp', '--scope', 'read'], {
      input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_servers', arguments: {} } })}\n`,
      encoding: 'utf8',
    })
    const answered = (bridge.stdout ?? '').includes('servers')
    record('the stdio bridge answers a read-scoped call', answered)

    const callLog = path.join(home, '.hh', '.logs', 'mcp-calls.ndjson')
    const lines = fs.existsSync(callLog) ? fs.readFileSync(callLog, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
    record('the call log records it', lines.some(line => line.tool === 'list_servers' && line.via === 'local'), `${lines.length} record(s)`)

    const failed = results.filter(result => !result.ok)
    console.log(`\n${results.length - failed.length}/${results.length} passed`)
    if (failed.length > 0)
      process.exitCode = 1
  })
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
