import { describe, expect, it } from 'vitest'
import { parseEntryRef, workspaceFlag } from '#src/cli/entry-ref'

describe('parseEntryRef', () => {
  it('takes an id, or a workspace and an id', () => {
    expect(parseEntryRef(' web ')).toEqual({ id: 'web' })
    expect(parseEntryRef('web', ' media ')).toEqual({ id: 'web', workspace: 'media' })
    expect(parseEntryRef('media/web')).toEqual({ id: 'web', workspace: 'media' })
    expect(parseEntryRef('media/web', 'media')).toEqual({ id: 'web', workspace: 'media' })
    // A blank `-w` means the default workspace, as on every other command.
    expect(parseEntryRef('web', '')).toEqual({ id: 'web' })
  })

  it('refuses a workspace that --workspace contradicts', () => {
    expect(parseEntryRef('media/web', 'default')).toEqual({ error: expect.stringContaining('"media", but --workspace says "default"') })
  })

  it('refuses anything that is not an id, so none becomes a path', () => {
    for (const raw of ['', ' ', '/', 'media/', '/web', 'a/b/c', '../web', 'media/..', '-', '_web', 'Web', 'web.log', 'web\\x'])
      expect(parseEntryRef(raw), raw).toHaveProperty('error')
    expect(parseEntryRef('web', '../x')).toHaveProperty('error')
  })
})

describe('workspaceFlag', () => {
  it('is nothing for the default workspace', () => {
    expect(workspaceFlag(undefined)).toBe('')
    expect(workspaceFlag('')).toBe('')
    expect(workspaceFlag('media')).toBe(' -w media')
  })
})
