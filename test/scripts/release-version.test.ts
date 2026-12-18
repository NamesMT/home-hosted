import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * The script reads the root it runs from, so version-sensitive cases use a throwaway root
 * rather than this repository's changing `package.json`.
 */
const repo = process.cwd()
const SCRIPT = path.join(repo, 'scripts', 'check-release-version.mjs')

const roots: string[] = []

function run(version: string, root?: string, ...extra: string[]): { code: number, out: string } {
  // A successful run warns on stderr, so `spawnSync` captures both streams.
  const script = root === undefined ? SCRIPT : path.join(root, 'scripts', 'check-release-version.mjs')
  const result = spawnSync(process.execPath, [script, version, ...extra], { encoding: 'utf8' })
  return {
    code: result.status ?? -1,
    out: `${result.stdout ?? ''}${result.stderr ?? ''}`,
  }
}

function git(cwd: string, args: string[]): void {
  const result = spawnSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=test', ...args], { cwd, encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
}

/** A `server.json` that agrees with `package.json`, so a case can be written by changing one field. */
function serverJson(options: { name?: string, version?: string, identifier?: string, transport?: string, scope?: string }) {
  return {
    $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
    name: options.name ?? 'io.github.NamesMT/home-hosted',
    version: options.version ?? '0.0.0',
    packages: [{
      registryType: 'npm',
      identifier: options.identifier ?? 'hh-release-test',
      version: options.version ?? '0.0.0',
      transport: { type: options.transport ?? 'stdio' },
      packageArguments: [{ type: 'positional', value: 'mcp' }, { type: 'named', name: '--scope', value: options.scope ?? 'read,logs' }],
    }],
  }
}
/** `released` commits land before the tag and `pending` after it; only the pending range is scanned. */
function project(options: { version: string, tag?: string, released?: string[], pending?: string[], mcp?: Partial<Parameters<typeof serverJson>[0]> }): string {
  const dir = fs.mkdtempSync(path.join(repo, '.hh-release-'))
  roots.push(dir)
  fs.cpSync(path.join(repo, 'scripts'), path.join(dir, 'scripts'), { recursive: true })
  // The script imports `semver`, so the throwaway root borrows this repository's dependencies.
  fs.symlinkSync(path.join(repo, 'node_modules'), path.join(dir, 'node_modules'), 'dir')
  fs.writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify({ name: 'hh-release-test', version: options.version, mcpName: 'io.github.NamesMT/home-hosted' })}\n`)
  const metadata = serverJson(options.mcp ?? {})
  metadata.version = options.mcp?.version ?? options.version
  metadata.packages[0]!.version = options.mcp?.version ?? options.version
  fs.writeFileSync(path.join(dir, 'server.json'), `${JSON.stringify(metadata, null, 2)}\n`)

  git(dir, ['init', '-q'])
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '-m', 'chore: base'])
  for (const subject of options.released ?? [])
    git(dir, ['commit', '-q', '--allow-empty', '-m', subject])
  if (options.tag !== undefined)
    git(dir, ['tag', options.tag])
  for (const subject of options.pending ?? [])
    git(dir, ['commit', '-q', '--allow-empty', '-m', subject])
  return dir
}

afterEach(() => {
  for (const dir of roots.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

describe('check-release-version', () => {
  it('refuses anything that is not a version', () => {
    for (const value of ['', 'nonsense', 'v0.7.18', '0.7', '0.7.18.1', 'latest']) {
      const { code, out } = run(value)
      expect(code, value).toBe(1)
      expect(out).toContain('is not a version')
    }
  })

  it('orders numeric prereleases and rejects malformed identifiers', () => {
    const root = project({ version: '1.0.0-rc.2' })
    expect(run('1.0.0-rc.10', root).code).toBe(0)
    for (const version of ['1.0.0-rc.1', '2.0.0-rc..1', '2.0.0-rc.01'])
      expect(run(version, root).code, version).toBe(1)
  })

  it('refuses a version with a leading zero, which semver and npm both reject', () => {
    for (const value of ['0.7.018', '0.07.18', '00.7.18']) {
      const { code, out } = run(value)
      expect(code, value).toBe(1)
      expect(out, value).toContain('is not a version')
    }
  })

  it('refuses a version that is not greater than the current one', () => {
    const root = project({ version: '0.7.18' })
    // The current version itself included: a re-dispatched release must not republish.
    for (const value of ['0.7.0', '0.7.16', '0.7.17', '0.7.18']) {
      const { code, out } = run(value, root)
      expect(code, value).toBe(1)
      expect(out).toContain('is not greater than the current')
    }
  })

  it('accepts the next patch, the next major, and a prerelease of the next patch', () => {
    // A breaking commit released before the tag must not block a patch: only the pending range counts.
    const root = project({ version: '0.7.17', tag: 'v0.7.17', released: ['feat!: drop node 18'] })
    for (const value of ['0.7.18', '1.0.0', '0.7.18-rc.1']) {
      const { code, out } = run(value, root)
      expect(code, `${value}: ${out}`).toBe(0)
    }
  })

  it('refuses a patch while a breaking commit is pending, and takes the same change as a minor', () => {
    const root = project({ version: '0.7.17', tag: 'v0.7.17', pending: ['feat!: drop node 20', 'docs: release notes'] })

    const { code, out } = run('0.7.18', root)
    expect(code).toBe(1)
    expect(out).toContain('breaking commit')
    expect(out).toContain('feat!: drop node 20')
    expect(run('0.8.0', root).code).toBe(0)
  })

  it('warns about a minor with no breaking commit behind it, without failing', () => {
    // Below 1.0 the minor is the breaking channel, so a minor with none pending is usually a patch
    // that was meant — a warning, not a refusal, since the person may know better.
    const root = project({ version: '0.7.17', tag: 'v0.7.17' })
    const { code, out } = run('0.8.0', root)
    expect(code).toBe(0)
    expect(out).toContain('no breaking commit pending')
  })

  /** Reads the live version, so the assertion does not rot with the next release. */
  it('refuses the version this repository already carries', () => {
    const { version } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'))
    const { code, out } = run(version)
    expect(code).toBe(1)
    expect(out).toContain('is not greater than the current')
  })

  it('refuses a server.json that disagrees with the package it publishes', () => {
    const cases: Array<[string, Partial<Parameters<typeof serverJson>[0]>]> = [
      ['version', { version: '0.0.1' }],
      ['name', { name: 'io.github.Other/x' }],
      ['identifier', { identifier: 'someone-else' }],
      ['stdio', { transport: 'sse' }],
      ['scope', { scope: 'admin' }],
    ]
    for (const [field, mcp] of cases) {
      const root = project({ version: '0.7.17', tag: 'v0.7.17', mcp })
      const { code, out } = run('0.7.18', root)
      expect(code, field).toBe(1)
      expect(out, field).toContain('server.json and package.json disagree')
    }
  })

  it('refuses a package that is missing its registry metadata', () => {
    const root = project({ version: '0.7.17', tag: 'v0.7.17' })
    fs.rmSync(path.join(root, 'server.json'))
    const { code, out } = run('0.7.18', root)
    expect(code).toBe(1)
    expect(out).toContain('server.json is missing')
  })

  it('syncs only the versions, and refuses when the names disagree', () => {
    const root = project({ version: '0.7.17', tag: 'v0.7.17', mcp: { version: '0.7.0' } })
    // A bump happened in package.json; the metadata carries the version of the previous release.
    const bumped = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    fs.writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ ...bumped, version: '0.7.18' }, null, 2)}\n`)
    expect(run('--sync-mcp', root).code).toBe(0)
    const synced = JSON.parse(fs.readFileSync(path.join(root, 'server.json'), 'utf8'))
    expect([synced.version, synced.packages[0].version]).toEqual(['0.7.18', '0.7.18'])
    expect(synced.name, 'the sync touches versions only').toBe('io.github.NamesMT/home-hosted')
    // A sync must not paper over a wrong identity.
    expect(run('--sync-mcp', root).code).toBe(0)
    const renamed = { ...synced, name: 'io.github.Other/x' }
    fs.writeFileSync(path.join(root, 'server.json'), `${JSON.stringify(renamed, null, 2)}\n`)
    const refused = run('--sync-mcp', root)
    expect(refused.code).toBe(1)
    expect(refused.out).toContain('refusing to sync')
  })

  it('verifies the released version after the bump', () => {
    const root = project({ version: '0.7.17', tag: 'v0.7.17' })
    // The workflow has bumped, synced and tagged: both files now say the requested version.
    for (const file of ['package.json', 'server.json']) {
      const path_ = path.join(root, file)
      const doc = JSON.parse(fs.readFileSync(path_, 'utf8'))
      doc.version = '0.7.18'
      if (doc.packages !== undefined)
        doc.packages[0].version = '0.7.18'
      fs.writeFileSync(path_, `${JSON.stringify(doc, null, 2)}\n`)
    }
    const ok = run('--verify-mcp', root, '0.7.18')
    expect(ok.code, ok.out).toBe(0)
    expect(ok.out).toContain('consistent')
  })

  /** Reads both files, so the assertion cannot rot: a release is blocked until they agree. */
  it('this repository\'s own metadata agrees', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'))
    const server = JSON.parse(fs.readFileSync(path.join(repo, 'server.json'), 'utf8'))
    expect(pkg.mcpName).toBe(server.name)
    expect(server.version).toBe(pkg.version)
    expect(server.packages[0]).toMatchObject({ registryType: 'npm', identifier: pkg.name, version: pkg.version, transport: { type: 'stdio' } })
    expect(server.packages[0].packageArguments[0]).toEqual({ type: 'positional', value: 'mcp' })
  })
  /** `split('\n')` leaves a CR-only file as one line, so the anchored `^##` never matches. */
  it('finds the section under every line ending', () => {
    const original = fs.readFileSync(path.join(repo, 'CHANGELOG.md'), 'utf8')
    // A version that exists in the shipped changelog, so the assertion is about the ending.
    const version = [...original.matchAll(/^## v(\d+\.\d+\.\d+)/gm)][0]?.[1]
    expect(version, 'the changelog must have at least one released version').toBeDefined()

    const dir = fs.mkdtempSync(path.join(repo, '.hh-notes-'))
    try {
      fs.cpSync(path.join(repo, 'scripts'), path.join(dir, 'scripts'), { recursive: true })
      const body = original.replace(/\r\n|\r/g, '\n')
      for (const [name, text] of [
        ['lf', body],
        ['crlf', body.replace(/\n/g, '\r\n')],
        ['cr', body.replace(/\n/g, '\r')],
      ] as const) {
        fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), text)
        const result = spawnSync(process.execPath, [path.join(dir, 'scripts', 'release-notes.mjs'), version!], { encoding: 'utf8' })
        expect(result.status, `${name}: ${result.stderr}`).toBe(0)
        expect(result.stdout, `${name} must find the section`).toContain(`v${version}`)
      }
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses a malformed version in release-notes with a usage line, not a stack trace', () => {
    const notes = path.join(process.cwd(), 'scripts', 'release-notes.mjs')
    for (const value of ['0.7.18)', '[', 'nonsense', '']) {
      const result = spawnSync(process.execPath, [notes, value], { encoding: 'utf8' })
      expect(result.status, value).toBe(1)
      expect(`${result.stdout}${result.stderr}`, value).toContain('usage: release-notes.mjs')
      expect(result.stderr, `${value} must not throw`).not.toContain('Unmatched')
    }
  })
})
