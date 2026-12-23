import { describe, expect, it } from 'vitest'
import { isUpdate, MAX_NOTE_LENGTH, MAX_NOTES_SHOWN, parseUpgradeNotes, updateView } from '#src/helpers/update-notice'

const record = (latest: string | null, notes: Array<{ version: string, text: string }> = []) => ({ nextAt: 1, checkedAt: 1, latest, notes, error: null })

describe('isUpdate', () => {
  it.each([
    ['0.24.10', '0.24.9', true],
    ['1.0.0', '0.99.99', true],
    ['1.0.0', '1.0.0-rc.1', true],
    ['0.24.9', '0.24.9', false],
    ['0.24.8', '0.24.9', false],
    ['0.9.0', '0.24.9', false],
    ['1.0.0-rc.1', '0.24.9', false],
    ['v1.0.0', '0.24.9', false],
    ['1.0', '0.24.9', false],
    ['1.0.0+build', '0.24.9', false],
    ['01.0.0', '0.24.9', false],
    ['1.0.0\n', '0.24.9', false],
    ['1.0.0', 'unknown', false],
    [null, '0.24.9', false],
  ])('%j over %j is %j', (candidate, running, expected) => {
    expect(isUpdate(candidate, running)).toBe(expected)
  })
})

describe('parseUpgradeNotes', () => {
  it('orders by version, not by text', () => {
    expect(parseUpgradeNotes({ '0.10.0': ['ten'], '0.9.0': ['nine'] }).map(note => note.text)).toEqual(['nine', 'ten'])
  })

  it('keeps one line of plain text: no escape, bidi or zero-width characters, and a length limit', () => {
    const [first, second] = parseUpgradeNotes({ '1.0.0': ['a\u001B[31mred\u202E\u200B\r\n  b\u009Bc', 'x'.repeat(5000)] })
    expect(first?.text).toBe('a[31mred bc')
    expect(second?.text).toHaveLength(MAX_NOTE_LENGTH + 1)
  })

  it('drops anything of another shape', () => {
    for (const raw of [undefined, null, 'text', ['a'], { 'latest': ['a'], '1.0.0': 'a' }, { '1.0.0': [1, null, {}, ' '] }])
      expect(parseUpgradeNotes(raw)).toEqual([])
  })
})

describe('updateView', () => {
  it('shows only the notes between the running and the new release', () => {
    const notes = ['0.23.0', '0.24.0', '0.24.5', '0.25.0', '0.26.0'].map(version => ({ version, text: version }))
    expect(updateView(record('0.25.0', notes), '0.24.0').notes.map(note => note.version)).toEqual(['0.24.5', '0.25.0'])
  })

  it('offers no link and no notes when the running release is current', () => {
    expect(updateView(record('0.25.0', [{ version: '0.25.0', text: 'act' }]), '0.25.0'))
      .toMatchObject({ available: false, latest: '0.25.0', releaseUrl: null, notes: [] })
  })

  it('counts the notes it leaves out', () => {
    const notes = Array.from({ length: MAX_NOTES_SHOWN + 3 }, () => ({ version: '0.25.0', text: 'act' }))
    const view = updateView(record('0.25.0', notes), '0.24.0')
    expect([view.notes.length, view.notesOmitted]).toEqual([MAX_NOTES_SHOWN, 3])
  })
})
