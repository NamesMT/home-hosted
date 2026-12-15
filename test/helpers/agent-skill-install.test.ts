import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { agentSkill } from '#src/helpers/agent-skill'
import { compareVersions, planChange, planSkill, readSkillState, removeSkill, skillDir, skillFile, skillTargets } from '#src/helpers/agent-skill-install'

const dirs: string[] = []

function home(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-skill-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/**
 * A directory link that works on every platform. On Windows a `dir` symlink needs elevation, but a
 * `junction` does not — so the platform picks the type rather than the test being skipped there.
 */
function linkDir(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
}

/** Write a SKILL.md by hand, to stand in for another release or a hand edit. */
function seed(root: string, content: string): string {
  const file = skillFile(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

describe('skillTargets', () => {
  it('offers the cross-client root by default and never one product\'s own', () => {
    const targets = skillTargets('/home/someone')
    const defaults = targets.filter(target => target.byDefault)
    expect(defaults).toHaveLength(1)
    expect(defaults[0]!.root).toBe(path.join('/home/someone', '.agents', 'skills'))
    expect(targets.map(target => target.id)).toEqual(['agents', 'claude'])
  })

  it('does not scan the real home when one is given', () => {
    // Compare resolved paths, not string prefixes: on Windows `path.join` yields backslashes, so
    // `startsWith('/nowhere')` asserted the separator of one platform rather than the behaviour.
    const given = path.resolve('/nowhere')
    for (const target of skillTargets(given))
      expect(path.relative(given, target.root).startsWith('..'), target.root).toBe(false)
  })
})

describe('compareVersions', () => {
  it('orders numerically, not lexically', () => {
    expect(compareVersions('0.9.0', '0.10.0')).toBeLessThan(0)
    expect(compareVersions('0.20.2', '0.20.10')).toBeLessThan(0)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1.2.0', '1.1.9')).toBeGreaterThan(0)
  })

  it('puts a prerelease below its release, so a prerelease skill still updates', () => {
    // Without this, a skill stamped by `0.20.2-rc.1` reads as "current" against `0.20.2` and is
    // never refreshed — the release that follows the rc is exactly when a refresh is wanted.
    expect(compareVersions('0.20.2-rc.1', '0.20.2')).toBeLessThan(0)
    expect(compareVersions('0.20.2', '0.20.2-rc.1')).toBeGreaterThan(0)
    expect(compareVersions('0.20.2-rc.1', '0.20.2-rc.2')).toBeLessThan(0)
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBeLessThan(0)
    expect(compareVersions('1.0.0-1', '1.0.0-alpha')).toBeLessThan(0)
  })

  it('ignores a leading v and build metadata, which semver does not order by', () => {
    expect(compareVersions('v1.2.0', '1.2.0')).toBe(0)
    expect(compareVersions('1.2.0+9', '1.2.0')).toBe(0)
    expect(compareVersions('1.2.0+9', '1.2.0+10')).toBe(0)
  })

  it('treats missing tail fields as zero', () => {
    expect(compareVersions('2', '2.0.0')).toBe(0)
    expect(compareVersions('2.1', '2.0.9')).toBeGreaterThan(0)
  })

  it('refuses to order something that is not a version', () => {
    for (const bad of ['', 'tomorrow', '1.x.0', 'x', '-1'])
      expect(compareVersions(bad, '1.0.0'), bad).toBeNull()
  })
})

describe('planChange', () => {
  it('installs when nothing is there', () => {
    expect(planChange({ present: false, version: null }, '1.0.0')).toEqual({ kind: 'install', from: null, to: '1.0.0' })
  })

  it('updates an older skill, keeps a newer one, and calls an equal one current', () => {
    expect(planChange({ present: true, version: '0.9.0' }, '1.0.0')).toEqual({ kind: 'update', from: '0.9.0', to: '1.0.0' })
    expect(planChange({ present: true, version: '2.0.0' }, '1.0.0')).toEqual({ kind: 'downgrade', from: '2.0.0', to: '1.0.0' })
    expect(planChange({ present: true, version: '1.0.0' }, '1.0.0')).toEqual({ kind: 'current', from: '1.0.0', to: '1.0.0' })
  })

  it('repairs a folder it cannot order, rather than leaving a skill nothing can refresh', () => {
    expect(planChange({ present: true, version: null }, '1.0.0')).toEqual({ kind: 'repair', from: null, to: '1.0.0' })
    expect(planChange({ present: true, version: 'not-a-version' }, '1.0.0')).toEqual({ kind: 'repair', from: null, to: '1.0.0' })
  })
})

describe('planSkill', () => {
  it('plans every target without writing anything', () => {
    const root = home()
    const targets = skillTargets(root)
    const plan = planSkill('1.0.0', targets)
    expect(plan.map(entry => entry.change.kind)).toEqual(['install', 'install'])
    expect(fs.existsSync(path.join(root, '.agents'))).toBe(false)
    expect(fs.existsSync(path.join(root, '.claude'))).toBe(false)
  })

  it('names the folder after the skill, as the spec requires', () => {
    const [entry] = planSkill('1.0.0', skillTargets('/x'))
    expect(entry!.dir).toBe(path.join('/x', '.agents', 'skills', 'home-hosted'))
    expect(entry!.file).toBe(path.join(entry!.dir, 'SKILL.md'))
    expect(skillDir('/x')).toBe(path.join('/x', 'home-hosted'))
  })

  it('reads a version another release left behind', () => {
    const root = home()
    seed(path.join(root, '.agents', 'skills'), agentSkill('0.19.0').content)
    const [agents] = planSkill('0.20.0', skillTargets(root))
    expect(agents!.change).toEqual({ kind: 'update', from: '0.19.0', to: '0.20.0' })
  })
})

describe('readSkillState', () => {
  it('reports absence instead of throwing on a missing file', () => {
    expect(readSkillState(path.join(home(), 'nope', 'SKILL.md'))).toEqual({ present: false, version: null })
  })

  it('reports a present skill with no readable version as present but unordered', () => {
    const root = home()
    seed(root, '---\nname: home-hosted\n---\nhand written\n')
    expect(readSkillState(skillFile(root))).toEqual({ present: true, version: null })
  })
})

describe('removeSkill', () => {
  it('removes only the skill folder, leaving the rest of the skills root alone', () => {
    const root = home()
    const skillsRoot = path.join(root, '.agents', 'skills')
    seed(skillsRoot, agentSkill('1.0.0').content)
    const someoneElses = path.join(skillsRoot, 'other-skill', 'SKILL.md')
    fs.mkdirSync(path.dirname(someoneElses), { recursive: true })
    fs.writeFileSync(someoneElses, '---\nname: other-skill\n---\n')

    expect(removeSkill(skillsRoot)).toBe(true)
    expect(fs.existsSync(path.join(skillsRoot, 'home-hosted'))).toBe(false)
    expect(fs.existsSync(someoneElses)).toBe(true)
    expect(fs.existsSync(skillsRoot)).toBe(true)
  })

  it('says nothing was removed when there was nothing there', () => {
    expect(removeSkill(path.join(home(), '.agents', 'skills'))).toBe(false)
  })

  it('never deletes unrelated files through a symlinked skill folder', () => {
    // The dangerous case: a symlinked folder is supported by clients, so the link is followed — but
    // recursing into it would destroy whatever else lives in a directory this program was never
    // told about. A symlink at `home-hosted` pointing at a project folder must take SKILL.md and the
    // link, and nothing else.
    const root = home()
    const skillsRoot = path.join(root, '.agents', 'skills')
    const shared = path.join(root, 'projects', 'servers')
    fs.mkdirSync(shared, { recursive: true })
    fs.writeFileSync(path.join(shared, 'SKILL.md'), agentSkill('1.0.0').content)
    fs.writeFileSync(path.join(shared, 'main.rs'), 'fn main() {}')
    fs.mkdirSync(path.join(shared, 'data'))
    fs.writeFileSync(path.join(shared, 'data', 'db.sqlite'), 'rows')
    fs.mkdirSync(skillsRoot, { recursive: true })
    linkDir(shared, path.join(skillsRoot, 'home-hosted'))

    expect(removeSkill(skillsRoot)).toBe(true)

    // The skill is gone from the agent's view...
    expect(fs.existsSync(path.join(skillsRoot, 'home-hosted'))).toBe(false)
    expect(fs.existsSync(path.join(shared, 'SKILL.md'))).toBe(false)
    // ...and the person's project is untouched.
    expect(fs.readFileSync(path.join(shared, 'main.rs'), 'utf8')).toBe('fn main() {}')
    expect(fs.readFileSync(path.join(shared, 'data', 'db.sqlite'), 'utf8')).toBe('rows')
  })

  it('unlinks a skill folder that is a symlink to a file, without touching that file', () => {
    const root = home()
    const skillsRoot = path.join(root, '.agents', 'skills')
    const file = path.join(root, 'not-a-dir.txt')
    fs.writeFileSync(file, 'the user\'s file')
    fs.mkdirSync(skillsRoot, { recursive: true })
    linkDir(file, path.join(skillsRoot, 'home-hosted'))

    expect(removeSkill(skillsRoot)).toBe(true)
    expect(fs.existsSync(path.join(skillsRoot, 'home-hosted'))).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).toBe('the user\'s file')
  })

  it('still unlinks a dangling symlink, which no longer resolves to anything', () => {
    const root = home()
    const skillsRoot = path.join(root, '.agents', 'skills')
    fs.mkdirSync(skillsRoot, { recursive: true })
    linkDir(path.join(root, 'gone'), path.join(skillsRoot, 'home-hosted'))

    expect(removeSkill(skillsRoot)).toBe(true)
    expect(fs.existsSync(path.join(skillsRoot, 'home-hosted'))).toBe(false)
  })
})
