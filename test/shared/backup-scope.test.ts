import { describe, expect, it } from 'vitest'
import {
  capturedIds,
  excludedIds,
  GLOBAL_RESTORE_ITEMS,
  sameScope,
  scopeOf,
  scopeSelection,
  selectedBy,
  selectionOf,
  selectionTouches,
  selectionWritesCredentials,
  unknownBackupIds,
} from '#src/shared/backup-scope'

function entry(id: string, leaves: Array<[string, boolean]> = [], selected = true) {
  return { id, selected, leaves: leaves.map(([leafId, ticked]) => ({ id: leafId, selected: ticked })) }
}

const TREE = [
  entry('global:settings'),
  entry('global:tls'),
  entry('workspace:default', [
    ['workspace:default:settings', true],
    ['workspace:default:servers', true],
    ['workspace:default:jobs', true],
  ]),
]

describe('the configured scope', () => {
  it('is the CLI\'s own two flags, so a schedule and a typed command mean the same thing', () => {
    expect(scopeSelection(undefined)).toEqual({})
    expect(scopeSelection({ mode: 'only', ids: ['global:settings'] })).toEqual({ include: ['global:settings'] })
    expect(scopeSelection({ mode: 'except', ids: ['global:secrets'] })).toEqual({ exclude: ['global:secrets'] })
  })
})

describe('the selection a scope and a flag share', () => {
  it('covers the leaves under a coarse id, and never the parent of a named leaf', () => {
    const only = selectionOf({ include: ['workspace:default'] })
    expect(only('workspace:default:servers')).toBe(true)
    expect(only('global:settings')).toBe(false)

    const leaf = selectionOf({ include: ['workspace:default:servers'] })
    expect(leaf('workspace:default'), 'a named leaf must not select its whole entry').toBe(false)
    // A job is a sibling leaf of the servers file: selecting one must not select the other.
    const jobs = selectionOf({ include: ['workspace:default:jobs'] })
    expect(jobs('workspace:default:jobs')).toBe(true)
    expect(jobs('workspace:default:servers')).toBe(false)
    expect(jobs('workspace:default:secrets')).toBe(false)
  })

  it('applies an exclusion after the inclusion, and to the leaves underneath', () => {
    const selects = selectionOf({ exclude: ['global:secrets'] })
    expect(selects('global:secrets:password')).toBe(false)
    expect(selects.isExcluded('global:secrets:password')).toBe(true)
    expect(selects('global:settings')).toBe(true)
  })
})

describe('the ids a ticked tree stands for', () => {
  it('names a wholly ticked entry whole, and a partial one by leaf', () => {
    expect(capturedIds(TREE)).toEqual(['global:settings', 'global:tls', 'workspace:default'])
    expect(capturedIds([entry('workspace:default', [['workspace:default:settings', true], ['workspace:default:servers', false]])]))
      .toEqual(['workspace:default:settings'])
  })

  it('spells the complement the same way, for a scope written as an exclusion', () => {
    expect(excludedIds(TREE)).toEqual([])
    expect(excludedIds([entry('workspace:default', [['workspace:default:settings', true], ['workspace:default:servers', false]])]))
      .toEqual(['workspace:default:servers'])
    expect(excludedIds([entry('global:tls', [], false), entry('global:settings')])).toEqual(['global:tls'])
  })
})

describe('what a ticked tree is stored as', () => {
  it('stores "everything ticked" as no scope at all, whatever the mode', () => {
    // Only the empty setting also covers a workspace declared later; an id list would narrow future passes.
    expect(scopeOf(TREE, 'only')).toEqual({ kind: 'everything' })
    expect(scopeOf(TREE, 'except')).toEqual({ kind: 'everything' })
  })

  it('refuses an empty tick rather than reading it as "everything"', () => {
    // An empty `include` means "all of it" to the API, which is the opposite of what was picked.
    expect(scopeOf([entry('global:settings', [], false)], 'only')).toEqual({ kind: 'nothing' })
    expect(scopeOf([entry('global:settings', [], false)], 'except')).toEqual({ kind: 'nothing' })
    expect(scopeOf([], 'only')).toEqual({ kind: 'nothing' })
  })

  it('writes the picked ids in the mode the person chose', () => {
    const partial = [entry('global:settings'), entry('global:tls', [], false), entry('workspace:default')]
    expect(scopeOf(partial, 'only')).toEqual({ kind: 'scope', scope: { mode: 'only', ids: ['global:settings', 'workspace:default'] } })
    expect(scopeOf(partial, 'except')).toEqual({ kind: 'scope', scope: { mode: 'except', ids: ['global:tls'] } })
  })
})

describe('unknownBackupIds', () => {
  const entries = [
    { id: 'global:tls' },
    { id: 'global:settings', items: [] },
    { id: 'workspace:default', items: [{ id: 'workspace:default:servers' }, { id: 'workspace:default:data:/srv/a' }] },
  ]

  it('accepts an entry, a leaf, and a prefix that covers leaves', () => {
    expect(unknownBackupIds(['global:tls', 'global:settings', 'workspace:default:servers', 'workspace:default:data:/srv/a'], entries)).toEqual([])
    expect(unknownBackupIds(['workspace:default:data'], entries)).toEqual([])
  })

  it('names a typo, which is the failure a scheduled pass would otherwise swallow', () => {
    expect(unknownBackupIds(['global:secret'], entries)).toEqual(['global:secret'])
    expect(unknownBackupIds(['workspace:ghost'], entries)).toEqual(['workspace:ghost'])
  })
})

describe('sameScope', () => {
  it('ignores the order the panel wrote the ids in, and compares modes', () => {
    expect(sameScope({ mode: 'only', ids: ['a', 'b'] }, { mode: 'only', ids: ['b', 'a'] })).toBe(true)
    expect(sameScope({ mode: 'only', ids: ['a'] }, { mode: 'except', ids: ['a'] })).toBe(false)
    expect(sameScope(null, undefined), 'both mean the default scope').toBe(true)
    expect(sameScope(null, { mode: 'only', ids: ['a'] })).toBe(false)
  })
})

/** For the same selection, the alias spelling and the id spelling must reach the same verdict. */
describe('the credential guard and the restore selection agree', () => {
  const credentials = GLOBAL_RESTORE_ITEMS.credentials
  const verdict = (include: string[]): boolean => selectionWritesCredentials({ include })

  it('treats the alias exactly as the id — the measured bypass', () => {
    expect(verdict(['global:secrets'])).toBe(true)
    expect(verdict(['secrets']), 'the alias selects the file, so the guard has to see it too').toBe(true)
  })

  it('agrees on the leaves, and on the field a person actually asked for', () => {
    for (const field of ['password', 'apiToken']) {
      expect(verdict([`global:secrets:${field}`]), field).toBe(true)
      expect(verdict([`secrets:${field}`]), `${field} under the alias`).toBe(true)
    }
  })

  it('agrees on the exclusions, which are what the docs recommend', () => {
    expect(selectionWritesCredentials({})).toBe(true)
    // `--all --exclude global:secrets` is the documented way for a token to restore everything else.
    expect(selectionWritesCredentials({ exclude: ['global:secrets'] })).toBe(false)
    expect(selectionWritesCredentials({ exclude: ['secrets'] }), 'the alias excludes it too').toBe(false)
    expect(selectionWritesCredentials({ include: ['secrets'], exclude: ['global:secrets'] })).toBe(false)
    expect(selectionWritesCredentials({ include: ['global:secrets'], exclude: ['secrets'] })).toBe(false)
  })

  it('names only the credential file, never its neighbours', () => {
    for (const include of [['global:settings'], ['config'], ['global:tls'], ['tls'], ['workspace:default']])
      expect(verdict(include), include.join()).toBe(false)
    expect(selectionWritesCredentials({ exclude: ['global:settings'] })).toBe(true)
  })

  it('treats an alias exclusion as covering the leaves it selects', () => {
    for (const exclude of [['secrets'], ['global:secrets']]) {
      const selects = selectionOf({ exclude })
      for (const field of ['password', 'apiToken']) {
        const leaf = {
          id: `${GLOBAL_RESTORE_ITEMS.credentials.id}:${field}`,
          aliases: GLOBAL_RESTORE_ITEMS.credentials.aliases.map(alias => `${alias}:${field}`),
        }
        expect(selectedBy(selects, leaf), `${exclude[0]} excludes ${field}`).toBe(false)
      }
      expect(selectionWritesCredentials({ exclude }), exclude.join()).toBe(false)
    }
    expect(selectionWritesCredentials({ include: ['global:secrets:password'] })).toBe(true)
    expect(selectionWritesCredentials({ include: ['global:secrets:password'], exclude: ['global:secrets:password'] })).toBe(false)
  })

  it('shares one declaration of the item, aliases included', () => {
    const selectsSecretsById = selectedBy(selectionOf({ include: ['secrets'] }), credentials)
    expect(selectsSecretsById, 'the restore selects it').toBe(true)
    expect(selectionTouches({ include: ['secrets'] }, credentials), 'and the guard agrees').toBe(true)
    for (const alias of credentials.aliases) {
      expect(selectedBy(selectionOf({ include: [alias] }), credentials), alias).toBe(true)
      expect(selectionTouches({ include: [alias] }, credentials), alias).toBe(true)
    }
  })
})
