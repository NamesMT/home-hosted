import { afterAll, beforeAll, expect, it } from 'vitest'
import { ERROR_CODES } from '#src/shared/error-codes'
import { makeFixture } from './api/fixture'

/**
 * Writes `docs/API_REFERENCE.md` from the routes and the error catalogue, and fails when it is stale.
 * `pnpm run docs:api` updates it.
 */

interface Operation {
  'summary': string
  'description'?: string
  'tags'?: string[]
  'parameters'?: Array<{ name: string, in: string }>
  'x-required-scope'?: string
}
interface Spec {
  tags: Array<{ name: string, description: string }>
  paths: Record<string, Record<string, Operation>>
}

let fixture: Awaited<ReturnType<typeof makeFixture>>
beforeAll(async () => {
  fixture = await makeFixture()
})
afterAll(() => fixture.cleanup())

const cell = (text: string): string => text.replaceAll('|', '\\|').replaceAll(/\s+/g, ' ').trim()

function endpointTables({ tags, paths }: Spec): string[] {
  const operations = Object.entries(paths).flatMap(([route, methods]) => Object.entries(methods).map(([method, operation]) => ({ route, method, operation })))
  const listed = tags.flatMap(({ name, description }) => {
    const own = operations.filter(({ operation }) => operation.tags?.[0] === name)
    return own.length === 0
      ? []
      : [
          `### ${name}`,
          '',
          `${description}.`,
          '',
          '| Endpoint | What it does | Scope | |',
          '| --- | --- | --- | --- |',
          ...own.map(({ route, method, operation }) => {
            const query = (operation.parameters ?? []).filter(parameter => parameter.in === 'query').map(parameter => parameter.name)
            const others = query.filter(key => key !== 'workspace')
            const what = [`${operation.summary}.`, operation.description, others.length === 0 ? undefined : `Query: ${others.map(key => `\`${key}\``).join(', ')}.`]
            return `| \`${method.toUpperCase()} ${route.replaceAll(/\{(\w+)\}/g, ':$1')}\` | ${cell(what.filter(Boolean).join(' '))} | ${operation['x-required-scope'] === undefined ? '—' : `\`${operation['x-required-scope']}\``} | ${query.includes('workspace') ? '✅' : ''} |`
          }),
          '',
        ]
  })
  expect(operations.filter(({ operation }) => !tags.some(tag => tag.name === operation.tags?.[0])).map(({ route }) => route), 'a route without a known tag is in no table').toEqual([])
  return listed
}

it('matches the routes and the error catalogue', async () => {
  const spec = await (await fixture.app.request('/openapi/spec.json')).json() as Spec
  await expect([
    '# API reference',
    '',
    '<!-- Generated from the code by `pnpm run docs:api`. Edit the route\'s `describeRoute` or `src/shared/error-codes.ts` instead. -->',
    '',
    'Every endpoint and error code. How to use them, with the live events and the TypeScript client, is in',
    '[API.md](./API.md); the full bodies and answers are in the panel\'s own spec, `GET /openapi/spec.json`.',
    '',
    '## Endpoints',
    '',
    '✅ takes `?workspace=<id>`; everything else is panel-wide. **Scope** is what an account needs',
    '([the scopes](./SECURITY.md#an-account-is-scoped-and-the-scopes-mean-something)); `—` needs no credential.',
    '',
    ...endpointTables(spec),
    '## Error codes',
    '',
    '`GET /api/meta` serves the same list as `errorCodes`.',
    '',
    '| `code` | status | meaning |',
    '| --- | --- | --- |',
    ...Object.entries(ERROR_CODES).map(([code, { status, meaning }]) => `| \`${code}\` | ${status} | ${cell(meaning)} |`),
    '',
  ].join('\n')).toMatchFileSnapshot('../docs/API_REFERENCE.md')
})
