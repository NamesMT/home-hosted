import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../../../test/helpers/strip-comments'

/**
 * A save reports its outcome through the fixed `flash()` toast; the page's note sits far below the fold.
 * A source scan: the defect is a missing call, and a faked composable would pass whatever the page did.
 */
const here = fileURLToPath(new URL('..', import.meta.url))
const view = (name: string): string => stripComments(fs.readFileSync(path.join(here, 'src', 'views', name), 'utf8'))

/** The body of `saveSettings`, so an assertion cannot be satisfied by an unrelated call elsewhere. */
function saveBody(source: string): string {
  const start = source.indexOf('async function saveSettings')
  expect(start, 'saveSettings must exist for this guard to mean anything').toBeGreaterThan(-1)
  // The function ends at the first line that closes it at column 0.
  const rest = source.slice(start)
  const end = rest.indexOf('\n}\n')
  return end === -1 ? rest : rest.slice(0, end)
}

describe('the settings pages report a save beside the button, not at the end of the scroll', () => {
  for (const name of ['SettingsView.vue', 'GlobalSettingsView.vue']) {
    it(`${name} flashes the outcome through the fixed toast`, () => {
      const source = view(name)
      expect(source, `${name} must import flash`).toMatch(/import \{[^}]*\bflash\b[^}]*\} from '@\/composables\/useUi'/)

      const body = saveBody(source)
      expect(body, `${name} must flash "nothing changed"`).toContain(`flash('nothing changed')`)
      expect(body, `${name} must flash a completed save`).toMatch(/flash\([^)]*saved[^)]*\)/)
    })
  }

  it('keeps the inline note as the record, not as the only signal', () => {
    // The note stays beside the toast: it keeps the text once the toast expires.
    for (const name of ['SettingsView.vue', 'GlobalSettingsView.vue']) {
      const source = view(name)
      expect(source, `${name} keeps its settings-note`).toContain('settings-note')
    }
  })
})
