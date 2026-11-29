import { describe, expect, it } from 'vitest'
import { backupArgsCli } from '../support/backup-args'

const { run } = backupArgsCli()

describe('backup flag guards', () => {
  it('refuses an empty --include rather than widening to everything', () => {
    const empty = run(['backup', 'create', '--include', ''])
    expect(empty.status, empty.output).toBe(1)
    expect(empty.output).toContain('--include is empty')
    expect(empty.output).toContain('--all')
  })

  it('refuses a --include made only of separators', () => {
    const commas = run(['backup', 'create', '--include', ',,,'])
    expect(commas.status, commas.output).toBe(1)
    expect(commas.output).toContain('--include is empty')
  })

  it('refuses --include together with --all', () => {
    const both = run(['backup', 'create', '--include', 'global:settings', '--all'])
    expect(both.status, both.output).toBe(1)
    expect(both.output).toContain('exclusive')
  })

  it('refuses create with neither --include nor --all', () => {
    const none = run(['backup', 'create', '--confirm'])
    expect(none.status, none.output).toBe(1)
    expect(none.output).toContain('name what to act on')
    expect(none.output).toContain('--all')
  })

  it('refuses restore with neither --include nor --all', () => {
    const none = run(['backup', 'restore', 'anything.zip', '--confirm'])
    expect(none.status, none.output).toBe(1)
    expect(none.output).toContain('name what to act on')
  })

  it('refuses an empty --exclude rather than excluding nothing', () => {
    const none = run(['backup', 'create', '--all', '--exclude', ''])
    expect(none.status, none.output).toBe(1)
    expect(none.output).toContain('--exclude is empty')
  })

  it('lists what could be backed up when neither flag is given', () => {
    const none = run(['backup', 'create'])
    expect(none.status, none.output).toBe(1)
    expect(none.output).toContain('name what to act on')
    expect(none.output).toContain('--exclude')
  })
})
