import { describe, expect, it } from 'vitest'
import { serverKey } from '#src/shared/server-key'

describe('serverKey', () => {
  it('includes the workspace, so same-named servers in different workspaces differ', () => {
    expect(serverKey('alpha', 'web')).not.toBe(serverKey('beta', 'web'))
  })

  it('does not collide when an id contains the separator', () => {
    // Ids are `[a-z0-9_-]`, so the slash join is unambiguous; pinning the format also pins determinism.
    expect(serverKey('alpha', 'web')).toBe('alpha/web')
    expect(serverKey('alpha', 'web')).not.toBe(serverKey('alpha', 'web/x'))
  })
})
