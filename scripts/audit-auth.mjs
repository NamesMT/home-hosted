/**
 * Ask a running panel two questions about its auth guard, from the published spec:
 *  1. does every write route refuse an anonymous caller (401/403)?
 *  2. does a valid session reach them? (so the refusals were the guard, not broken routes)
 *
 * `/_hh` is excluded: it is the CLI's local channel, where a session is the wrong credential.
 *
 *     HHOSTED_HOME=/tmp/hh-audit node dist/cli.js up --foreground --port 6982 &
 *     HHOSTED_HOME=/tmp/hh-audit HHOSTED_SECRET=audit-secret-123456 node dist/cli.js account create audit --scope read,lifecycle,config,proxy,admin
 *     pnpm run audit:auth
 *
 * `AUDIT_PORT`, `AUDIT_ID` and `AUDIT_SECRET` override the defaults above.
 */
import process from 'node:process'

const PORT = Number(process.env.AUDIT_PORT ?? 6982)
const BASE = `http://127.0.0.1:${PORT}`
const ID = process.env.AUDIT_ID ?? 'audit'
const SECRET = process.env.AUDIT_SECRET ?? 'audit-secret-123456'
/** A throwaway account the account routes act on, so the walk cannot delete its own subject. */
const SUBJECT = 'audit-subject'

/** Routes that answer a write method for a reason other than a credential. */
const ANONYMOUS_EXEMPT = new Map([
  ['POST /api/auth/login', 'you must be able to sign in before you have a session'],
  ['POST /api/auth/logout', 'signing out when signed out is a no-op'],
])

const spec = await (await fetch(`${BASE}/openapi/spec.json`)).json()
const writes = []
for (const [route, methods] of Object.entries(spec.paths ?? {})) {
  for (const method of Object.keys(methods)) {
    if (['post', 'patch', 'put', 'delete'].includes(method))
      writes.push(`${method.toUpperCase()} ${route}`)
  }
}
writes.sort()

/**
 * Routes the session pass does not call. The walk must never destroy the session it asserts with
 * (as `logout` would too, skipped below).
 */
const SESSION_SKIP = new Map([
  ['POST /api/proxy/engine', 'installs an engine binary; the anonymous pass already proves it is guarded'],
  ['DELETE /api/auth/password', 'turns the guard off, which ends every session by design'],
])

function call(method, route, headers, body) {
  return fetch(`${BASE}${route.replace(/\{[^}]+\}/g, 'probe')}`, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: method === 'DELETE' ? undefined : body ?? '{}',
    signal: AbortSignal.timeout(15_000),
  })
}

let failures = 0
function fail(message) {
  failures += 1
  console.log(`FAIL  ${message}`)
}

// ---- pass 1: anonymous ----
for (const route of writes) {
  const [method, path] = route.split(' ')
  let status
  try {
    status = (await call(method, path, {}, '{}')).status
  }
  catch (error) {
    fail(`${route} could not be called — ${error.message}`)
    continue
  }
  const exempt = ANONYMOUS_EXEMPT.get(route)
  if (exempt !== undefined) {
    // An exempt route must really answer: a 401 here would mean nobody can sign in.
    if (status === 401 || status === 403)
      fail(`${route} refused an anonymous caller, but ${exempt}`)
    continue
  }
  // Only the proxy engine is answered here; to anyone else the path does not exist.
  if (path.startsWith('/_gate/') && status === 404)
    continue
  if (status !== 401 && status !== 403)
    fail(`${route} answered ${status} with no credential — expected 401/403`)
}
console.log(`anonymous: ${writes.length} write routes probed, ${failures === 0 ? 'all refused' : `${failures} failure(s)`}`)

// ---- pass 2: a valid session ----
const login = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ id: ID, secret: SECRET }),
})
// `Set-Cookie`'s value begins with the cookie and continues with attributes; a browser sends only the
// first segment, and `fetch` keeps no jar, so the probe has to cut it.
const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]
if (!cookie.includes('=')) {
  fail(`sign-in answered ${login.status} with no session cookie`)
}
else {
  const before = failures
  let reached = 0
  const unreachable = []
  // The subject the `:id` account routes act on. It has to exist for a `PATCH`/`DELETE` to answer
  // anything other than 404, and it must not be the account whose session is being used.
  const made = await call('POST', '/api/auth/accounts', { cookie }, JSON.stringify({ id: SUBJECT, label: 'Audit subject', scopes: ['read'] }))
  if (made.status !== 200 && made.status !== 201)
    fail(`could not create the audit subject — status ${made.status}`)

  // Checked separately, patch before delete: in alphabetical order the delete removes the subject first.
  const orderSensitive = new Set([
    'PATCH /api/auth/accounts/{id}',
    'DELETE /api/auth/accounts/{id}',
  ])

  for (const routeOf of writes) {
    const [method, original] = routeOf.split(' ')
    // Skip the local channel (wrong credential) and the route that would end this session.
    if (!original.startsWith('/api/') || routeOf === 'POST /api/auth/logout')
      continue
    if (orderSensitive.has(routeOf) || SESSION_SKIP.has(routeOf))
      continue
    const path = original.replace(/\{[^}]+\}/g, 'probe')
    let status
    try {
      status = (await call(method, path, { cookie }, '{}')).status
    }
    catch (error) {
      unreachable.push(`${method} ${original} could not be called — ${error.message}`)
      continue
    }
    if (status === 401 || status === 403)
      unreachable.push(`${method} ${original} -> ${status}`)
    else
      reached += 1
  }
  for (const method of ['PATCH', 'DELETE']) {
    const path = `/api/auth/accounts/${SUBJECT}`
    let status
    try {
      status = (await call(method, path, { cookie }, JSON.stringify({ label: 'Audit subject 2' }))).status
    }
    catch (error) {
      unreachable.push(`${method} ${path} could not be called — ${error.message}`)
      continue
    }
    if (status !== 200)
      unreachable.push(`${method} ${path} -> ${status}`)
    else
      reached += 1
  }

  if (unreachable.length) {
    fail(`${unreachable.length} route(s) refused a valid session`)
    for (const u of unreachable) console.log(`        ${u}`)
  }
  console.log(`session: ${reached} route(s) reached with a valid session`)
  if (reached === 0)
    fail('no /api write route accepted a valid session — the session pass proves nothing')
  else if (failures === before)
    console.log('session: no /api write route refused a valid session')
}

console.log(failures === 0 ? '\nOK — the write surface is guarded, and a session reaches it' : `\n${failures} failure(s)`)
if (failures)
  process.exitCode = 1
