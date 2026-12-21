/**
 * Walk the panel's mutating actions against the BUILT panel (`pnpm run build` first), reading every
 * value back from the API: does a save persist, a create appear, a delete remove.
 *
 * Usage: `pnpm run verify:actions`. It boots `dist/cli.js` on a free port (override with `VERIFY_PORT`)
 * with its own account in a private directory under `HHOSTED_HOME` or the system temp directory.
 * Only that private directory is removed. Run it after any change to a route's request or response shape.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

async function freePort() {
  const probe = net.createServer()
  await new Promise((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', resolve)
  })
  const { port } = probe.address()
  await new Promise(resolve => probe.close(resolve))
  return port
}

const PORT = Number(process.env.VERIFY_PORT ?? await freePort())
const BASE = `http://127.0.0.1:${PORT}`
const parent = process.env.HHOSTED_HOME || os.tmpdir()
fs.mkdirSync(parent, { recursive: true })
const HOME = fs.mkdtempSync(path.join(parent, 'hh-verify-'))
const env = { ...process.env, HHOSTED_HOME: HOME, HHOSTED_PROJECT: HOME }
const ACCOUNT = 'verify'
const SECRET = 'verify-secret-123456'
/** `<id>:<secret>`, the bearer form of the account created below. */
const TOKEN = `${ACCOUNT}:${SECRET}`

const results = []
function record(name, ok, detail) {
  if (!ok)
    process.exitCode = 1
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

async function api(path, init = {}) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(TOKEN === null ? {} : { authorization: `Bearer ${TOKEN}` }),
      ...(init.headers ?? {}),
    },
  })
  const text = await res.text()
  let body
  try { body = JSON.parse(text) }
  catch { body = text }
  return { status: res.status, body, headers: res.headers }
}

async function waitForPanel(up, timeoutMs = 60_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (up.exitCode !== null || up.signalCode !== null)
      return false
    try {
      const runtime = JSON.parse(fs.readFileSync(path.join(HOME, '.hh', 'run.json'), 'utf8'))
      if (runtime.pid !== up.pid || runtime.port !== PORT)
        return false
      const res = await fetch(`${BASE}/healthz`)
      if (res.ok)
        return true
    }
    catch {}
    await new Promise(r => setTimeout(r, 400))
  }
  return false
}

async function main() {
  console.log(`home: ${HOME}  base: ${BASE}`)

  // A throwaway home with a known credential, so the walk needs no setup from the caller.
  const account = spawnSync(
    process.execPath,
    ['dist/cli.js', 'account', 'create', ACCOUNT, '--scope', 'read,lifecycle,config,proxy,admin'],
    { env: { ...env, HHOSTED_SECRET: SECRET }, encoding: 'utf8' },
  )
  if (account.status !== 0) {
    record('the walk can create its account', false, (account.stderr || account.stdout).slice(0, 300))
    return
  }

  const up = spawn(process.execPath, ['dist/cli.js', 'up', '--foreground', '--port', String(PORT)], {
    // A deploy step runs with the entry's cwd, so its marker must be told where to land: inside
    // the throwaway home this walk deletes, never whatever directory the walk was run from.
    env: { ...env, HH_VERIFY_DIR: HOME },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  up.stderr.on('data', (d) => { stderr += d })

  try {
    if (!await waitForPanel(up)) {
      record('panel boots', false, `stderr: ${stderr.slice(-400)}`)
      return
    }
    record('panel boots', true)

    // ---- servers: create, edit, read back, delete ----
    const created = await api('/api/servers', {
      method: 'POST',
      body: JSON.stringify({ id: 'verify1', command: 'node', args: ['-e', 'setInterval(()=>{},1000)'] }),
    })
    record('create a server', created.status === 200 || created.status === 201, `status ${created.status}`)

    const patched = await api('/api/servers/verify1', {
      method: 'PATCH',
      body: JSON.stringify({ label: 'Verified Label' }),
    })
    record('patch a server', patched.status === 200, `status ${patched.status}`)

    const readBack = await api('/api/servers')
    const found = (readBack.body.servers ?? []).find(s => s.id === 'verify1')
    record('a patched label reads back', found?.config?.label === 'Verified Label', `got ${JSON.stringify(found?.config?.label)}`)

    // A secret is reported as set, never read back. The entry must declare the name in `secretEnv`
    // first: an undeclared name is refused before any value is stored.
    const secretValue = 'sk-verify-should-never-be-returned'
    const declare = await api('/api/servers/verify1', {
      method: 'PATCH',
      body: JSON.stringify({ secretEnv: ['VERIFY_TOKEN_NAME'] }),
    })
    record('declare a secret name on the entry', declare.status === 200, `status ${declare.status}`)

    const setSecret = await api('/api/servers/verify1/secrets', {
      method: 'PUT',
      body: JSON.stringify({ set: { VERIFY_TOKEN_NAME: secretValue } }),
    })
    record('write the secret value', setSecret.status === 200, `status ${setSecret.status}`)

    const afterSecret = await api('/api/servers')
    const withSecret = (afterSecret.body.servers ?? []).find(s => s.id === 'verify1')
    record(
      'the secret name is reported as set',
      (withSecret?.secretEnvSet ?? []).includes('VERIFY_TOKEN_NAME'),
      `secretEnvSet ${JSON.stringify(withSecret?.secretEnvSet)}`,
    )
    record(
      'the secret VALUE never comes back over the wire',
      !JSON.stringify(afterSecret.body).includes(secretValue),
      'the response carries no plaintext secret',
    )

    // ---- workspace settings: write, read back (a different store from the panel's) ----
    const wsPatch = await api('/api/settings/workspace', {
      method: 'PATCH',
      body: JSON.stringify({ logs: { keep: 7 } }),
    })
    record('patch workspace settings', wsPatch.status === 200, `status ${wsPatch.status}`)
    const wsRead = await api('/api/settings/workspace')
    record('the workspace setting reads back', wsRead.body?.logs?.keep === 7, `got ${JSON.stringify(wsRead.body?.logs?.keep)}`)

    // ---- jobs: create, read back ----
    const job = await api('/api/jobs', {
      method: 'POST',
      body: JSON.stringify({ id: 'verifyjob', command: 'node', schedule: '*/5 * * * *' }),
    })
    record('create a job', job.status === 200 || job.status === 201, `status ${job.status}`)

    const jobs = await api('/api/jobs')
    record('the job reads back', (jobs.body.jobs ?? []).some(j => j.id === 'verifyjob'), `count ${(jobs.body.jobs ?? []).length}`)

    // ---- settings: write, read back ----
    const before = await api('/api/settings')
    const beforeLabel = before.body?.control?.label
    const setLabel = await api('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify({ control: { label: 'Verification Panel' } }),
    })
    record('patch control settings', setLabel.status === 200, `status ${setLabel.status}`)
    const after = await api('/api/settings')
    record('the label persists', after.body?.control?.label === 'Verification Panel', `was ${JSON.stringify(beforeLabel)}, now ${JSON.stringify(after.body?.control?.label)}`)

    // `POST /api/backups` creates; plan-then-confirm is the `/_hh` CLI channel's. An `apply` key is a 400.
    const backup = await api('/api/backups', { method: 'POST', body: JSON.stringify({}) })
    record(
      'a backup is taken and named in the list',
      backup.status === 201 && typeof backup.body.file?.name === 'string' && backup.body.file.sizeBytes > 0,
      `status ${backup.status}, file ${backup.body.file?.name ?? 'none'} (${backup.body.file?.sizeBytes ?? 0} B)`,
    )

    const listedBackups = await api('/api/backups')
    record(
      'the archive is in the list it returns',
      (listedBackups.body.files ?? []).some(f => f.name === backup.body.file?.name),
      `count ${(listedBackups.body.files ?? []).length}`,
    )

    // Restore into the scratch home just captured. `include` is omitted, not empty: `include: []`
    // selects nothing. `exclude` must be accepted on `/api` as on `/_hh`.
    const restored = await api('/api/backups/restore', {
      method: 'POST',
      body: JSON.stringify({
        name: backup.body.file.name,
        exclude: ['global:secrets'],
      }),
    })
    record(
      'restore accepts the documented request shape',
      restored.status === 200,
      `status ${restored.status}${restored.status !== 200 ? ` — ${JSON.stringify(restored.body).slice(0, 160)}` : ''}`,
    )
    record(
      'restore reports what it did, naming the items it restored',
      restored.status === 200 && Array.isArray(restored.body.appliedIds) && restored.body.appliedIds.length > 0,
      `${restored.body.appliedIds?.length ?? 0} item(s) applied, ${restored.body.skipped?.length ?? 0} skipped`,
    )
    record(
      'the excluded item was skipped rather than restored',
      (restored.body.skipped ?? []).some(line => /Global secrets/i.test(line)),
      `skipped ${restored.body.skipped?.length ?? 0}`,
    )

    // The entry the restore wrote back is still there and still reads as itself.
    const afterRestore = await api('/api/servers')
    const survived = (afterRestore.body.servers ?? []).find(s => s.id === 'verify1')
    record(
      'the restored entry still reads back',
      survived !== undefined,
      `servers ${(afterRestore.body.servers ?? []).length}`,
    )

    // Deploy on both live channels: `/api/servers/:id/deploy` (client) and `/_hh/servers/:id/deploy`
    // (CLI, `run.json` token). The offline path is `test/cli/deploy.test.ts`'s.
    const marker = `deploy-marker-${Date.now()}`
    const declared = await api('/api/servers/verify1', {
      method: 'PATCH',
      body: JSON.stringify({
        deploy: {
          steps: [{ command: process.execPath, args: ['-e', `require('node:fs').writeFileSync(require('node:path').join(process.env.HH_VERIFY_DIR ?? '.', '${marker}'), 'ok')`] }],
          restart: false,
        },
      }),
    })
    record('declare a deploy step on the entry', declared.status === 200, `status ${declared.status}`)

    const deployRun = await api('/api/servers/verify1/deploy', { method: 'POST', body: JSON.stringify({}) })
    record(
      'deploy through /api reports its outcome',
      deployRun.status === 200 && typeof deployRun.body.ok === 'boolean',
      `status ${deployRun.status}, ok ${JSON.stringify(deployRun.body.ok)}, failedStep ${JSON.stringify(deployRun.body.failedStep ?? null)}`,
    )

    // `/_hh` takes `run.json`'s token, not a bearer, so read it from the home this walk made.
    const localToken = JSON.parse(fs.readFileSync(path.join(HOME, '.hh', 'run.json'), 'utf8')).token
    const deployLocal = await fetch(`${BASE}/_hh/servers/verify1/deploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-home-hosted-token': localToken },
      body: '{}',
      signal: AbortSignal.timeout(60_000),
    })
    const deployLocalBody = await deployLocal.json().catch(() => ({}))
    record(
      'deploy through the local channel (/​_hh) reaches the route',
      deployLocal.status === 200 && typeof deployLocalBody.ok === 'boolean',
      `status ${deployLocal.status}, ok ${JSON.stringify(deployLocalBody.ok)}`,
    )

    // Patch one policy toggle and check the others survive: a patch derived with `.partial()` would
    // inject the schema defaults and overwrite them.
    const beforePolicy = await api('/api/settings/workspace')
    const beforeDefaults = beforePolicy.body?.notifications?.defaults ?? {}
    const policyPatch = await api('/api/settings/workspace', {
      method: 'PATCH',
      body: JSON.stringify({ notifications: { defaults: { onHost: true } } }),
    })
    record('patch one notification policy toggle', policyPatch.status === 200, `status ${policyPatch.status}`)

    const afterPolicy = await api('/api/settings/workspace')
    const afterDefaults = afterPolicy.body?.notifications?.defaults ?? {}
    record(
      'the toggled field reads back as set',
      afterDefaults.onHost === true,
      `onHost ${JSON.stringify(afterDefaults.onHost)}`,
    )
    const collateral = Object.keys(beforeDefaults).filter(key =>
      key !== 'onHost' && JSON.stringify(beforeDefaults[key]) !== JSON.stringify(afterDefaults[key]))
    record(
      'no other policy field was overwritten by the patch',
      collateral.length === 0,
      collateral.length ? `changed: ${collateral.join(', ')}` : `${Object.keys(afterDefaults).length} field(s) unchanged`,
    )

    // Destinations are replaced whole as a list; the credential lives apart (`…/token`), so none is sent.
    const destination = { kind: 'webhook', id: 'verifyhook', enabled: true, url: 'https://example.invalid/hook' }
    const addDestination = await api('/api/settings/workspace', {
      method: 'PATCH',
      body: JSON.stringify({ notifications: { destinations: [destination] } }),
    })
    record('add a notification destination', addDestination.status === 200, `status ${addDestination.status}`)

    const listedDestinations = await api('/api/settings/workspace')
    const dests = listedDestinations.body?.notifications?.destinations ?? []
    record(
      'the destination is listed with its kind and id',
      dests.some(d => d.id === 'verifyhook' && d.kind === 'webhook'),
      `${dests.length} destination(s): ${dests.map(d => `${d.kind}/${d.id}`).join(', ') || '(none)'}`,
    )

    // The `PUT` sibling is not walked: it verifies the token with Telegram, an outbound call.
    const clearToken = await api('/api/notifications/destinations/verifyhook/token', { method: 'DELETE' })
    record(
      'clearing a destination credential is accepted (idempotent when none is set)',
      clearToken.status === 200,
      `status ${clearToken.status}`,
    )

    // Removing it is sending the list without it — a replace, not a merge.
    const removeDestination = await api('/api/settings/workspace', {
      method: 'PATCH',
      body: JSON.stringify({ notifications: { destinations: [] } }),
    })
    record('remove the destination by sending an empty list', removeDestination.status === 200, `status ${removeDestination.status}`)
    const afterRemove = await api('/api/settings/workspace')
    record(
      'the destination is gone',
      (afterRemove.body?.notifications?.destinations ?? []).length === 0,
      `${(afterRemove.body?.notifications?.destinations ?? []).length} left`,
    )

    // ---- accounts: a SESSION can manage them; a credential cannot ----
    const bearerCreate = await api('/api/auth/accounts', {
      method: 'POST',
      body: JSON.stringify({ id: 'viaBearer', label: 'Bearer', scopes: ['read'] }),
    })
    record('a bearer token may NOT create an account', bearerCreate.status === 403, `status ${bearerCreate.status}`)

    const login = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ id: 'verify', secret: TOKEN?.split(':').slice(1).join(':') ?? '' }),
    })
    record('sign in', login.status === 200, `status ${login.status}`)
    const cookie = login.headers.get('set-cookie')?.split(';')[0] ?? ''

    const viaSession = await api('/api/auth/accounts', {
      method: 'POST',
      headers: { cookie },
      body: JSON.stringify({ id: 'verifyacct', label: 'Verify', scopes: ['read'] }),
    })
    record('a session creates an account', viaSession.status === 200 || viaSession.status === 201, `status ${viaSession.status}`)

    const acctPatch = await api('/api/auth/accounts/verifyacct', {
      method: 'PATCH',
      headers: { cookie },
      body: JSON.stringify({ label: 'Verified Account' }),
    })
    record('a session patches an account', acctPatch.status === 200, `status ${acctPatch.status}`)

    const acctList = await api('/api/auth/accounts', { headers: { cookie } })
    const listed = (acctList.body.accounts ?? []).find(a => a.id === 'verifyacct')
    record('the patched account label reads back', listed?.label === 'Verified Account', `got ${JSON.stringify(listed?.label)}`)

    // ---- proxy: read ----
    const proxy = await api('/api/proxy')
    record('read the proxy config', proxy.status === 200, `status ${proxy.status}`)

    // ---- openapi ----
    const spec = await api('/openapi/spec.json')
    record('the OpenAPI spec loads', spec.status === 200 && typeof spec.body === 'object', `status ${spec.status}`)

    // A workspace created without an id gets one derived from its label.
    const wsCreated = await api('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ label: 'Verify Workspace' }),
    })
    record('create a workspace', wsCreated.status === 200 || wsCreated.status === 201, `status ${wsCreated.status}`)
    const wsId = wsCreated.body.workspace?.id
    record('the id is derived from the label', typeof wsId === 'string' && wsId.length > 0, `id ${JSON.stringify(wsId)}`)

    const wsListed = await api('/api/workspaces')
    record('the workspace is listed', (wsListed.body.workspaces ?? []).some(w => w.id === wsId), `count ${(wsListed.body.workspaces ?? []).length}`)

    const wsRenamed = await api(`/api/workspaces/${wsId}`, {
      method: 'PATCH',
      body: JSON.stringify({ label: 'Verify Renamed' }),
    })
    record('rename the workspace', wsRenamed.status === 200, `status ${wsRenamed.status}`)
    const wsRenamedRead = await api('/api/workspaces')
    const renamed = (wsRenamedRead.body.workspaces ?? []).find(w => w.id === wsId)
    record('the new label reads back', renamed?.label === 'Verify Renamed', `got ${JSON.stringify(renamed?.label)}`)

    const wsRemoved = await api(`/api/workspaces/${wsId}`, { method: 'DELETE' })
    record('remove the workspace', wsRemoved.status === 200, `status ${wsRemoved.status}`)
    const wsAfterRemove = await api('/api/workspaces')
    record('the workspace is gone', !(wsAfterRemove.body.workspaces ?? []).some(w => w.id === wsId))

    // Each action must also move the reported status, not just answer 200.
    const started = await api('/api/servers/verify1/start', { method: 'POST', body: JSON.stringify({}) })
    record('start a server', started.status === 200, `status ${started.status}`)

    const running = await api('/api/servers')
    const startedEntry = (running.body.servers ?? []).find(s => s.id === 'verify1')
    record(
      'the server reports running, or a refusal that says why',
      ['running', 'starting'].includes(startedEntry?.status) || typeof startedEntry?.lastError === 'string',
      `status ${JSON.stringify(startedEntry?.status)}, lastError ${JSON.stringify(startedEntry?.lastError)}`,
    )

    const stopped = await api('/api/servers/verify1/stop', { method: 'POST', body: JSON.stringify({}) })
    record('stop a server', stopped.status === 200, `status ${stopped.status}`)
    const afterStop = await api('/api/servers')
    const stoppedEntry = (afterStop.body.servers ?? []).find(s => s.id === 'verify1')
    record('the server reports stopped', ['stopped', 'stopping'].includes(stoppedEntry?.status), `status ${JSON.stringify(stoppedEntry?.status)}`)

    // ---- jobs: run one, and read the run's outcome ----
    const ran = await api('/api/jobs/verifyjob/run', { method: 'POST', body: JSON.stringify({}) })
    record('run a job', ran.status === 202 && typeof ran.body.runId === 'string', `status ${ran.status}, runId ${JSON.stringify(ran.body.runId)}`)
    let finished = null
    for (let attempt = 0; attempt < 60 && typeof ran.body.runId === 'string'; attempt++) {
      const read = await api(`/api/jobs/verifyjob/runs/${encodeURIComponent(ran.body.runId)}`)
      if (read.status === 200 && typeof read.body.run?.outcome === 'string' && read.body.run.endedAt != null) {
        finished = read.body.run
        break
      }
      await new Promise(resolve => setTimeout(resolve, 250))
    }
    record(
      'the run reports its outcome and exit code',
      finished !== null && finished.outcome === 'ok' && finished.exitCode === 0,
      `run ${JSON.stringify(finished)}`,
    )

    // Report how much of the published write surface this walk covers, and that every route it
    // names still exists. Printed, not floored: a floor invites padding the sample.
    const writeRoutes = []
    for (const [route, methods] of Object.entries(spec.body.paths ?? {})) {
      for (const method of Object.keys(methods)) {
        if (['post', 'patch', 'put', 'delete'].includes(method))
          writeRoutes.push(`${method.toUpperCase()} ${route}`)
      }
    }
    const exercised = [
      'POST /api/servers',
      'PATCH /api/servers/{id}',
      'PUT /api/servers/{id}/secrets',
      'DELETE /api/servers/{id}',
      'POST /api/servers/{id}/start',
      'POST /api/servers/{id}/stop',
      'POST /api/servers/{id}/deploy',
      'POST /api/jobs',
      'POST /api/jobs/{id}/run',
      'PATCH /api/settings',
      'PATCH /api/settings/workspace',
      'DELETE /api/notifications/destinations/{id}/token',
      'POST /api/backups',
      'POST /api/backups/restore',
      'POST /api/auth/login',
      'POST /api/auth/accounts',
      'PATCH /api/auth/accounts/{id}',
      'POST /api/workspaces',
      'PATCH /api/workspaces/{id}',
      'DELETE /api/workspaces/{id}',
    ]
    const missing = exercised.filter(route => !writeRoutes.includes(route))
    record(
      'every public write route exercised here is published',
      missing.length === 0,
      missing.length ? `absent from the spec: ${missing.join(', ')}` : `${exercised.length} of ${writeRoutes.length} write routes`,
    )

    // ---- delete the server, confirm removal ----
    const del = await api('/api/servers/verify1', { method: 'DELETE' })
    record('delete a server', del.status === 200, `status ${del.status}`)
    const afterDel = await api('/api/servers')
    record('the deleted server is gone', !(afterDel.body.servers ?? []).some(s => s.id === 'verify1'))
  }
  finally {
    if (up.exitCode === null && up.signalCode === null) {
      const closed = new Promise(resolve => up.once('close', resolve))
      up.kill('SIGTERM')
      const force = setTimeout(() => up.kill('SIGKILL'), 5000)
      await closed
      clearTimeout(force)
    }
  }

  const failed = results.filter(r => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length) {
    console.log('FAILURES:')
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail ?? ''}`)
  }
}

try {
  await main()
}
finally {
  fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 3 })
}
