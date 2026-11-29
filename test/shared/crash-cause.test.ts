import { describe, expect, it } from 'vitest'
import { crashExcerpt } from '#src/shared/crash-cause'

describe('crashExcerpt', () => {
  it('keeps the message and drops a Node stack, its caret and its version banner', () => {
    const stderr = [
      '/srv/app/server.js:3',
      '  throw new Error(\'boom: missing env DATABASE_URL\')',
      '  ^',
      '',
      'Error: boom: missing env DATABASE_URL',
      '    at Object.<anonymous> (/srv/app/server.js:3:9)',
      '    at node:internal/main/run_main_module:28:49',
      '',
      'Node.js v24.4.0',
    ]
    expect(crashExcerpt(stderr, 1)).toEqual(['Error: boom: missing env DATABASE_URL'])
    expect(crashExcerpt(stderr).at(-1)).toBe('Error: boom: missing env DATABASE_URL')
  })

  it('is empty for an older panel that sends nothing', () => {
    expect(crashExcerpt(undefined)).toEqual([])
  })
})
