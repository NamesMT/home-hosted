import { describe, expect, it } from 'vitest'
import { existingLogFile } from '#src/shared/log-download'

/** The route answers 404 for a name not in the entry's file list, so a link built by convention always fails. */
describe('the log download picks only a file that exists', () => {
  it('offers the conventional name when the panel lists it', () => {
    expect(existingLogFile([{ name: 'web.log' }], 'web.log')).toBe('web.log')
  })

  it('offers nothing when the list is empty, however persistence is configured', () => {
    expect(existingLogFile([], 'web.log')).toBeNull()
  })

  it('offers nothing when only rotations exist, since the conventional name is not among them', () => {
    expect(existingLogFile([{ name: 'web.log.1' }, { name: 'web.log.2' }], 'web.log')).toBeNull()
  })

  it('never answers with a name the panel does not list', () => {
    const listed = [{ name: 'web.log' }, { name: 'web.log.1' }]
    const answer = existingLogFile(listed, 'other.log')
    expect(answer).toBeNull()
    expect(listed.some(file => file.name === answer)).toBe(false)
  })
})
