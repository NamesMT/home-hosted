import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanScratch, makeHome, scratch, takeArchive, writeDumpingWorkspace } from '../support/backup-outcome'
import { runCli } from '../support/run-cli'

afterEach(cleanScratch)

describe('a restore that names a file path', () => {
  it('says which directory the name belongs to, that a path is not a name, and which flag takes one', () => {
    const { home, backups } = makeHome()
    const name = takeArchive(home)
    const elsewhere = scratch('hh-outcome-carry-')
    fs.copyFileSync(path.join(backups, name), path.join(elsewhere, name))

    const result = runCli(['backup', 'restore', path.join(elsewhere, name), '--all', '--confirm'], { home, env: { NO_COLOR: '1' } })
    expect(result.status, result.stderr).toBe(1)
    expect(result.output).toContain('.backups')
    expect(result.output).toContain('not a path')
    expect(result.output).toContain('--from')
  }, 90_000)
})

describe('the notes after an apply', () => {
  it('names a dump the archive carried but no entry will load', () => {
    const { home } = makeHome()
    writeDumpingWorkspace(home)

    const name = takeArchive(home)

    const result = runCli(['backup', 'restore', name, '--all', '--confirm'], { home, env: { NO_COLOR: '1' } })
    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('no load hook')
  }, 90_000)

  it('carries it in the `skipped` array a script reads', () => {
    const { home } = makeHome()
    writeDumpingWorkspace(home)

    const name = takeArchive(home)

    const result = runCli(['backup', 'restore', name, '--all', '--confirm', '--json'], { home, env: { NO_COLOR: '1' } })
    expect(result.status, result.output).toBe(0)
    const body = JSON.parse(result.stdout) as { apply: boolean, skipped: string[] }
    expect(body.apply).toBe(true)
    expect(body.skipped.join('\n')).toContain('no load hook')
  }, 90_000)
})
