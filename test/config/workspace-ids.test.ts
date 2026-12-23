import { describe, expect, it } from 'vitest'
import { declaredWorkspaceIds } from '#src/config/workspace-ids'
import { parseWorkspacesFile } from '#src/config/workspaces'

/** What a registry could hold for each field, right and wrong; the two readers must agree on every mix. */
const ENTRIES: unknown[] = [
  { id: 'default', label: 'Default' },
  { id: 'media', label: 'x'.repeat(60) },
  { id: 'a'.repeat(80), label: 'long' },
  { id: 'web', label: 'Web', colour: 'red' },
  { id: 'Upper', label: 'x' },
  { id: '', label: 'x' },
  { id: '-x', label: 'x' },
  { id: 'x\n', label: 'x' },
  { id: 'x', label: '' },
  { id: 'x', label: 'x'.repeat(61) },
  { id: 'x' },
  { label: 'x' },
  { id: 1, label: 'x' },
  'default',
  null,
  [],
]
const LISTS: unknown[] = [[], ...ENTRIES.map(entry => [entry]), ...ENTRIES.map(entry => [ENTRIES[0], entry]), {}, 'x', null]
const METAS: unknown[] = [undefined, {}, { writtenBy: '0.24.0', schema: 3 }, { schema: 0 }, { schema: 1.5 }, { schema: '1' }, { writtenBy: 1 }, { schema: 1, later: true }, { schema: null }, null, 'x', [], [1]]
const SCHEMAS: unknown[] = [undefined, './workspaces.schema.json', 1, null]

describe('declaredWorkspaceIds', () => {
  it('answers what the schema does', () => {
    const documents: unknown[] = [null, 1, 'x', [], {}, { later: true }]
    for (const workspaces of LISTS) {
      for (const meta of METAS) {
        for (const $schema of SCHEMAS)
          documents.push({ $schema, meta, workspaces }, { workspaces, meta, later: [1] })
      }
    }
    for (const document of documents) {
      const text = JSON.stringify(document)
      const read = (): unknown => JSON.parse(text)
      expect(declaredWorkspaceIds(read()), text).toEqual(parseWorkspacesFile(read()).workspaces?.map(workspace => workspace.id) ?? null)
    }
  })
})
