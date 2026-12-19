import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

/**
 * `release.yml` pushes the release commit and its tag as one atomic push, after checking the commit
 * it is on top of is the one the gate tested. These cases run that step's own shell body against a
 * throwaway remote, so the guard cannot be quietly replaced by a rebase that publishes untested work.
 */

const workflow = path.join(process.cwd(), '.github', 'workflows', 'release.yml')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/** The step's run body, dedented exactly as the workflow declares it. */
function pushScript(): string {
  const lines = fs.readFileSync(workflow, 'utf8').split('\n')
  const start = lines.findIndex(line => line.trim() === '- name: Push the commit and the tag')
  expect(start, 'the push step is still named as this test expects').toBeGreaterThan(-1)
  const run = lines.findIndex((line, index) => index > start && line.trim() === 'run: |')
  expect(run, 'the push step still runs a shell body').toBeGreaterThan(-1)
  const body: string[] = []
  for (const line of lines.slice(run + 1)) {
    // The body ends at the first line that is no longer indented under the step.
    if (line.trim().length > 0 && !line.startsWith('          '))
      break
    body.push(line.slice(10))
  }
  return body.join('\n')
}

/** One extracted body, written per test so the shared cleanup cannot delete it under a later case. */
function writeScript(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-release-guard-'))
  dirs.push(dir)
  const file = path.join(dir, 'push.sh')
  fs.writeFileSync(file, pushScript())
  return file
}
function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  if (result.status !== 0)
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  return result.stdout.trim()
}

/** A bare remote and a clone holding one commit on `main`. */
function repository(): { remote: string, work: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-release-'))
  dirs.push(root)
  const remote = path.join(root, 'remote.git')
  git(root, 'init', '-q', '--bare', remote)
  // The step pushes `refs/heads/main` by name, so the clone's branch is renamed rather than guessed:
  // a clone takes the name from the remote's HEAD, which a bare repo created here does not have.
  const work = path.join(root, 'work')
  git(root, 'clone', '-q', remote, work)
  git(work, 'checkout', '-q', '-B', 'main')
  git(work, 'config', 'user.email', 'test@example.invalid')
  git(work, 'config', 'user.name', 'test')
  fs.writeFileSync(path.join(work, 'a'), 'a\n')
  git(work, 'add', 'a')
  git(work, 'commit', '-qm', 'base')
  git(work, 'push', '-q', 'origin', 'HEAD:main')
  // Point the bare remote's HEAD at the branch it now has, so a later clone lands on it by name
  // instead of guessing `master` and arriving with no `main`.
  git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main')
  return { remote, work }
}

/** The commit, tag and push changelogen leaves behind, then the step itself. */
function release(scriptPath: string, work: string, options: { tag?: string, dispatched?: string } = {}) {
  const tag = options.tag ?? 'v0.2.0'
  fs.writeFileSync(path.join(work, 'release'), 'release\n')
  git(work, 'add', 'release')
  git(work, 'commit', '-qm', 'chore(release): 0.2.0')
  git(work, 'tag', '-a', tag, '-m', tag)
  return spawnSync('bash', [scriptPath], {
    cwd: work,
    encoding: 'utf8',
    env: { ...process.env, TAG: tag, VERSION: '0.2.0', GITHUB_SHA: options.dispatched ?? git(work, 'rev-parse', 'HEAD^') },
  })
}

describe('release.yml push step', () => {
  it('publishes the release commit and its tag together', () => {
    const { remote, work } = repository()
    const result = release(writeScript(), work)
    expect(result.status).toBe(0)
    const head = git(work, 'rev-parse', 'HEAD')
    expect(git(remote, 'rev-parse', 'main')).toBe(head)
    expect(git(remote, 'rev-list', '-n1', 'v0.2.0')).toBe(head)
  })

  it('refuses to publish when main moved during the release, instead of replaying onto it', () => {
    const { remote, work } = repository()
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-other-'))
    dirs.push(other)
    git(other, 'clone', '-q', remote, 'clone')
    const clone = path.join(other, 'clone')
    // Whatever branch the remote actually has, checked out as `main` from that exact tip: the local
    // name is not guaranteed to be `main` on every platform.
    const remoteBranch = git(remote, 'symbolic-ref', '--short', 'HEAD')
    git(clone, 'checkout', '-q', '-B', 'main', `origin/${remoteBranch}`)
    git(clone, 'config', 'user.email', 'test@example.invalid')
    git(clone, 'config', 'user.name', 'test')
    fs.writeFileSync(path.join(clone, 'untested'), 'x\n')
    git(clone, 'add', 'untested')
    git(clone, 'commit', '-qm', 'untested')
    git(clone, 'push', '-q', 'origin', 'main')
    const moved = git(clone, 'rev-parse', 'HEAD')

    const result = release(writeScript(), work)
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}${result.stderr}`).toMatch(/main moved during the release/)
    // Nothing landed: no untested commit under the tag, no tag at all.
    expect(git(remote, 'rev-parse', 'main')).toBe(moved)
    expect(git(remote, 'tag', '-l')).toBe('')
  })

  it('refuses a tag that does not name the release commit', () => {
    const { remote, work } = repository()
    const tag = 'v0.2.0'
    fs.writeFileSync(path.join(work, 'release'), 'release\n')
    git(work, 'add', 'release')
    git(work, 'commit', '-qm', 'chore(release): 0.2.0')
    git(work, 'tag', '-a', tag, '-m', tag)
    fs.writeFileSync(path.join(work, 'stray'), 'stray\n')
    git(work, 'add', 'stray')
    git(work, 'commit', '-qm', 'stray')

    const result = spawnSync('bash', [writeScript()], {
      cwd: work,
      encoding: 'utf8',
      env: { ...process.env, TAG: tag, VERSION: '0.2.0', GITHUB_SHA: git(work, 'rev-parse', 'HEAD^') },
    })
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}${result.stderr}`).toMatch(/does not point at the release commit/)
    expect(git(remote, 'tag', '-l')).toBe('')
  })

  it('refuses a commit that was not built on the dispatched one', () => {
    const { work } = repository()
    const result = release(writeScript(), work, { dispatched: '0'.repeat(40) })
    expect(result.status).not.toBe(0)
    expect(`${result.stdout}${result.stderr}`).toMatch(/was built on/)
  })

  it('never publishes a tag the push did not name, even with push.followTags set', () => {
    const { remote, work } = repository()
    git(work, 'config', 'push.followTags', 'true')
    fs.writeFileSync(path.join(work, 'release'), 'release\n')
    git(work, 'add', 'release')
    git(work, 'commit', '-qm', 'chore(release): 0.2.0')
    git(work, 'tag', '-a', 'v0.2.0', '-m', 'v0.2.0')
    git(work, 'tag', '-a', 'v9.9.9-stray', '-m', 'stray')

    const result = spawnSync('bash', [writeScript()], {
      cwd: work,
      encoding: 'utf8',
      env: { ...process.env, TAG: 'v0.2.0', VERSION: '0.2.0', GITHUB_SHA: git(work, 'rev-parse', 'HEAD^') },
    })
    expect(result.status).toBe(0)
    expect(git(remote, 'tag', '-l', 'v0.2.0')).toBe('v0.2.0')
    expect(git(remote, 'tag', '-l', 'v9.9.9-stray')).toBe('')
  })
})
