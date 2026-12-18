import { describe, expect, it } from 'vitest'
import { sameGrant, serverChoices, serverGrant, serverGrantLabel, serverGrantValid, serverModeOf } from '#src/shared/account-form'

describe('the account form\'s server grant', () => {
  const declared = [
    { workspaceId: 'default', id: 'gateway' },
    { workspaceId: 'staging', id: 'gateway' },
    { workspaceId: 'default', id: 'files' },
    { workspaceId: 'staging', id: 'webhooks' },
  ]

  it('groups one checkbox per id, naming every workspace that declares it', () => {
    expect(serverChoices(declared, null, [])).toEqual([
      { id: 'files', workspaces: ['default'] },
      { id: 'gateway', workspaces: ['default', 'staging'] },
      { id: 'webhooks', workspaces: ['staging'] },
    ])
  })

  it('offers only the servers of workspaces the account may use', () => {
    expect(serverChoices(declared, ['staging'], []).map(choice => choice.id)).toEqual(['gateway', 'webhooks'])
  })

  it('keeps a granted id that no longer exists, so opening an account never drops a name', () => {
    expect(serverChoices(declared, null, ['retired'])).toContainEqual({ id: 'retired', workspaces: [] })
  })

  it('reads the API\'s two states back as the form\'s three', () => {
    expect(serverModeOf(undefined)).toBe('every')
    expect(serverModeOf([])).toBe('none')
    expect(serverModeOf(['gateway'])).toBe('selected')
  })

  it('sends absent for every server, `[]` for none, and the ids otherwise', () => {
    expect(serverGrant('every', ['ignored'])).toBeNull()
    expect(serverGrant('none', ['ignored'])).toEqual([])
    expect(serverGrant('selected', ['gateway'])).toEqual(['gateway'])
  })

  it('refuses an empty selection: it means "none", which has its own mode', () => {
    expect(serverGrantValid('selected', [])).toBe(false)
    expect(serverGrantValid('selected', ['gateway'])).toBe(true)
    expect(serverGrantValid('every', [])).toBe(true)
    expect(serverGrantValid('none', [])).toBe(true)
  })

  it('compares a grant as a set, so an untouched list is not re-sent', () => {
    expect(sameGrant(undefined, null)).toBe(true)
    expect(sameGrant(['a', 'b'], ['b', 'a'])).toBe(true)
    expect(sameGrant(['a'], ['a', 'b'])).toBe(false)
    expect(sameGrant(undefined, [])).toBe(false)
    expect(sameGrant([], null)).toBe(false)
  })

  it('labels a grant in one line', () => {
    const copy = { every: 'every server', none: 'no server' }
    expect(serverGrantLabel(undefined, copy)).toBe('every server')
    expect(serverGrantLabel([], copy)).toBe('no server')
    expect(serverGrantLabel(['gateway', 'files'], copy)).toBe('gateway, files')
  })
})
