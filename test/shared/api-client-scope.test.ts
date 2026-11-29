import { expect, it } from 'vitest'
import { scoped, useWorkspaceResolver } from '#src/shared/api-client'

/** A blank id must fall through to the resolver: `?workspace=` is a 404 on a named default, and `??` keeps `''`. */
it('treats a blank workspace as unnamed, and appends to a path that already has a query', () => {
  useWorkspaceResolver(() => 'alpha')
  expect(scoped('/api/logs/x', '')).toBe('/api/logs/x?workspace=alpha')
  expect(scoped('/api/logs/x', null)).toBe('/api/logs/x?workspace=alpha')
  expect(scoped('/api/logs/x')).toBe('/api/logs/x?workspace=alpha')
  expect(scoped('/api/logs/x', 'beta')).toBe('/api/logs/x?workspace=beta')
  expect(scoped('/api/logs/x/download?file=a.log', 'alpha'))
    .toBe('/api/logs/x/download?file=a.log&workspace=alpha')

  useWorkspaceResolver(() => null)
  expect(scoped('/api/logs/x', '')).toBe('/api/logs/x')
  expect(scoped('/api/logs/x')).toBe('/api/logs/x')
  expect(scoped('/api/logs/x/download?file=a.log')).toBe('/api/logs/x/download?file=a.log')
})
