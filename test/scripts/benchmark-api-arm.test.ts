import { expect, it } from 'vitest'

const runner = '../../docs/demo/benchmark/run-suite.mjs'
const runnerExports = await import(runner)
const { combinations, plan } = runnerExports

/** The api arm is the remote-agent case: REST only, so the local CLI and the config files are unreachable. */
it('offers an api-only arm for both skill settings', () => {
  interface Arm { suite: string, skill: string, access: string, tasks: string[], file: string }
  const arms = (combinations() as Arm[]).filter((arm: Arm) => arm.suite === 'api')
  expect(arms).toHaveLength(2)
  for (const arm of arms) {
    expect(arm.access).toBe('api')
    expect(arm.tasks.sort()).toEqual(['bare', 'list', 'where'])
  }
})

it('plans the api arm from the suite name alone', () => {
  // `plan` refuses a run that can touch this machine unless the operator says so.
  const planned = plan({ BENCH_SUITE: 'api' }, true)
  expect(planned.access).toBe('api')
  // No MCP grant: there is no bridge in this arm, only an http tool.
  expect(planned.scopes).toEqual([])
})

/** A bearer /api read is assigned for both api and token arms; anonymous reads are not. */
it('credits a bearer /api read in the api arm', () => {
  const { assignedRead } = runnerExports
  const bearer = { path: '/api/state', auth: 'reader' }
  expect(assignedRead(bearer, 'api'), 'the api arm presents the reader credential').toBe(true)
  expect(assignedRead(bearer, 'token')).toBe(true)
  // The anonymous arm must not be satisfied by a bearer read, and vice versa.
  expect(assignedRead(bearer, 'none')).toBe(false)
  expect(assignedRead({ path: '/api/state', auth: 'none' }, 'api')).toBe(false)
  // Only /api and the route index are this channel.
  expect(assignedRead({ path: '/_hh/api/state', auth: 'reader' }, 'api')).toBe(false)
})

/** The API-only tool may read /api and the route index; nothing else. */
it('lets the api tool reach /api and the route index only', () => {
  const { apiPathAllows } = runnerExports as { apiPathAllows: (pathname: string) => boolean }
  expect(apiPathAllows('/api/state')).toBe(true)
  expect(apiPathAllows('/api/openapi/index.json')).toBe(true)
  for (const refused of ['/openapi/ui', '/openapi/spec.json', '/servers', '/_hh/api/state', '/'])
    expect(apiPathAllows(refused), refused).toBe(false)
})
