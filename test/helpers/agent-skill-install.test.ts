import type { AgentSkillInput } from '#src/helpers/agent-skill'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { renderAgentSkill } from '#src/helpers/agent-skill'
import { compareVersions, hhOnPath, planSkill, readTrackedDirs, refreshInstalledSkills, removeSkill, SKILL_TARGET_IDS, skillCommand, skillFile, skillTargets, writeTrackedDirs } from '#src/helpers/agent-skill-install'

/** Every path is a throwaway: nothing here may read or write the real home's skills roots. */
const dirs: string[] = []

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-skill-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/** A directory link on every platform: a `junction` needs no elevation on Windows. */
function linkDir(target: string, linkPath: string): void {
  fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
}

function seed(root: string, content: string): string {
  const file = skillFile(root)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

function skill(home: string, overrides: Partial<AgentSkillInput> = {}): AgentSkillInput {
  return { version: '1.2.0', command: 'hh', home: path.join(home, '.home-hosted'), ...overrides }
}

describe('skillTargets', () => {
  it('lists every advertised id once, each with a root inside the home it was given', () => {
    const home = scratch()
    const targets = skillTargets(home)
    expect(targets.map(target => target.id)).toEqual(SKILL_TARGET_IDS)
    for (const target of targets)
      expect(path.relative(home, target.root).startsWith('..'), target.id).toBe(false)
  })

  it('writes agents and claude by default, even before Claude Code is set up, and dsh only when asked', () => {
    const defaults = skillTargets(scratch()).filter(target => target.byDefault).map(target => target.id)
    expect(defaults).toEqual(['agents', 'claude'])
  })

  it('follows DSH_HOME for the dsh root', () => {
    const home = scratch()
    expect(skillTargets(home).find(target => target.id === 'dsh')!.root).toBe(path.join(home, '.dsh', 'skills'))
    expect(skillTargets(home, { DSH_HOME: '/opt/dsh' }).find(target => target.id === 'dsh')!.root).toBe(path.join('/opt/dsh', 'skills'))
  })
})

describe('tracked directories', () => {
  it('round-trips, dedupes and resolves, and removes the file when the list empties', () => {
    const file = path.join(scratch(), '.hh', 'agent-skills.json')
    expect(readTrackedDirs(file)).toEqual([])
    const ensure = (dir: string): void => void fs.mkdirSync(dir, { recursive: true })
    writeTrackedDirs(file, ['/a', '/a', '/b/../c'], ensure)
    expect(readTrackedDirs(file)).toEqual([path.resolve('/a'), path.resolve('/c')])
    writeTrackedDirs(file, [], ensure)
    expect(fs.existsSync(file)).toBe(false)
  })

  it('reads an unreadable or malformed file as no directories', () => {
    const file = path.join(scratch(), 'agent-skills.json')
    fs.writeFileSync(file, '{"dirs": 3}')
    expect(readTrackedDirs(file)).toEqual([])
    fs.writeFileSync(file, 'not json')
    expect(readTrackedDirs(file)).toEqual([])
  })
})

describe('compareVersions', () => {
  it('follows semver precedence for numbers, prereleases and build metadata', () => {
    const ordered = ['0.9.0', '0.10.0-rc', '0.10.0-rc.1', '0.10.0-rc.2', '0.10.0-rc.10', '0.10.0-rc.beta', '0.10.0', '0.10.1']
    for (let index = 1; index < ordered.length; index++) {
      expect(compareVersions(ordered[index - 1]!, ordered[index]!), `${ordered[index - 1]} < ${ordered[index]}`).toBeLessThan(0)
      expect(compareVersions(ordered[index]!, ordered[index - 1]!)).toBeGreaterThan(0)
    }
    expect(compareVersions('v1.0.0+9', '1.0.0')).toBe(0)
    expect(compareVersions('1.0', '1.0.0')).toBe(0)
    expect(compareVersions('latest', '1.0.0')).toBeNull()
  })
})

describe('planSkill', () => {
  it('tells install, current, update and newer apart, writing nothing', () => {
    const home = scratch()
    const wanted = skill(home)
    const roots = ['a', 'b', 'c', 'd', 'e'].map(name => path.join(home, name))
    const targets = roots.map(root => ({ id: 'agents' as const, label: '', root, byDefault: true }))
    seed(roots[1]!, renderAgentSkill(wanted))
    seed(roots[2]!, renderAgentSkill({ ...wanted, version: '1.1.9' }))
    seed(roots[3]!, renderAgentSkill({ ...wanted, command: 'node /elsewhere/home-hosted.mjs' }))
    seed(roots[4]!, renderAgentSkill({ ...wanted, version: '1.3.0' }))

    const plan = planSkill(targets, wanted)

    expect(plan.map(entry => entry.change)).toEqual(['install', 'current', 'update', 'update', 'newer'])
    expect(plan[2]!.installed).toEqual({ version: '1.1.9', home: wanted.home })
    expect(fs.existsSync(roots[0]!)).toBe(false)
  })

  it('updates a hand-written skill with no version rather than leaving it stale forever', () => {
    const home = scratch()
    const root = path.join(home, 'skills')
    seed(root, '---\nname: home-hosted\n---\nhand written\n')
    expect(planSkill([{ id: 'agents', label: '', root, byDefault: true }], skill(home))[0]!.change).toBe('update')
  })
})

describe('refreshInstalledSkills', () => {
  const defaultHome = (home: string): string => path.join(home, '.home-hosted')

  it('installs nothing, and reports the default roots that have no skill', () => {
    const home = scratch()
    const outcome = refreshInstalledSkills(skillTargets(home), skill(home), defaultHome(home))
    expect(outcome.refreshed).toEqual([])
    expect(outcome.missing.map(target => target.id)).toEqual(['agents', 'claude'])
    expect(fs.readdirSync(home)).toEqual([])
  })

  it('refreshes an older skill for this panel, and keeps a newer one', () => {
    const home = scratch()
    const agents = skillTargets(home).find(target => target.id === 'agents')
    const claude = skillTargets(home).find(target => target.id === 'claude')
    const old = seed(agents!.root, renderAgentSkill(skill(home, { version: '1.0.0' })))
    const newer = renderAgentSkill(skill(home, { version: '9.0.0' }))
    seed(claude!.root, newer)

    const outcome = refreshInstalledSkills(skillTargets(home), skill(home), defaultHome(home))

    expect(outcome.refreshed).toEqual([old])
    expect(fs.readFileSync(old, 'utf8')).toBe(renderAgentSkill(skill(home)))
    expect(fs.readFileSync(skillFile(claude!.root), 'utf8')).toBe(newer)
  })

  it('leaves a skill that points at another panel home alone, so a dev panel cannot take it over', () => {
    const home = scratch()
    const agents = skillTargets(home).find(target => target.id === 'agents')
    const theirs = renderAgentSkill(skill(home, { version: '1.0.0', home: path.join(home, 'real-panel') }))
    seed(agents!.root, theirs)

    const outcome = refreshInstalledSkills(skillTargets(home), skill(home, { home: path.join(home, 'dev-panel') }), defaultHome(home))

    expect(outcome.refreshed).toEqual([])
    expect(fs.readFileSync(skillFile(agents!.root), 'utf8')).toBe(theirs)
  })

  it('reads a skill that names no home (0.21.0 wrote none) as the default home\'s', () => {
    const home = scratch()
    const agents = skillTargets(home).find(target => target.id === 'agents')
    const file = seed(agents!.root, '---\nname: home-hosted\nmetadata:\n  version: "0.21.0"\n---\nrun `hh status`\n')

    expect(refreshInstalledSkills(skillTargets(home), skill(home, { home: path.join(home, 'other') }), defaultHome(home)).refreshed).toEqual([])
    expect(refreshInstalledSkills(skillTargets(home), skill(home), defaultHome(home)).refreshed).toEqual([file])
  })

  it('skips a root it cannot read, and still refreshes the others', () => {
    const home = scratch()
    const agents = skillTargets(home).find(target => target.id === 'agents')
    const claude = skillTargets(home).find(target => target.id === 'claude')
    fs.mkdirSync(skillFile(agents!.root), { recursive: true }) // a directory where the file should be
    const file = seed(claude!.root, renderAgentSkill(skill(home, { version: '1.0.0' })))

    const outcome = refreshInstalledSkills(skillTargets(home), skill(home), defaultHome(home))

    expect(outcome.error).toBeNull()
    expect(outcome.refreshed).toEqual([file])
  })

  /** POSIX and not root: Windows ignores the mode bits, and root ignores the permission. */
  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('reports a failed write instead of throwing', () => {
    const home = scratch()
    const agents = skillTargets(home).find(target => target.id === 'agents')
    const file = seed(agents!.root, renderAgentSkill(skill(home, { version: '1.0.0' })))
    fs.chmodSync(path.dirname(file), 0o555)
    try {
      const outcome = refreshInstalledSkills(skillTargets(home), skill(home), defaultHome(home))
      expect(outcome.refreshed).toEqual([])
      expect(outcome.error).not.toBeNull()
    }
    finally {
      fs.chmodSync(path.dirname(file), 0o755)
    }
  })
})

describe('removeSkill', () => {
  it('removes only SKILL.md, and the folder only when that empties it', () => {
    const root = path.join(scratch(), 'skills')
    seed(root, 'x')
    const sibling = seed(path.join(root, '..', 'other'), 'y')
    expect(removeSkill(root)).toBe(true)
    expect(fs.existsSync(path.join(root, 'home-hosted'))).toBe(false)
    expect(fs.existsSync(sibling)).toBe(true)

    const kept = path.join(root, 'home-hosted', 'notes.md')
    seed(root, 'x')
    fs.writeFileSync(kept, 'the user\'s')
    expect(removeSkill(root)).toBe(true)
    expect(fs.existsSync(skillFile(root))).toBe(false)
    expect(fs.readFileSync(kept, 'utf8')).toBe('the user\'s')
  })

  it('says nothing was removed when there was nothing there', () => {
    expect(removeSkill(path.join(scratch(), 'skills'))).toBe(false)
  })

  it('never deletes through a symlinked skill folder beyond SKILL.md', () => {
    const home = scratch()
    const root = path.join(home, 'skills')
    const project = path.join(home, 'projects', 'servers')
    fs.mkdirSync(path.join(project, 'data'), { recursive: true })
    fs.writeFileSync(path.join(project, 'SKILL.md'), 'x')
    fs.writeFileSync(path.join(project, 'data', 'db.sqlite'), 'rows')
    fs.mkdirSync(root)
    linkDir(project, path.join(root, 'home-hosted'))

    expect(removeSkill(root)).toBe(true)
    expect(fs.existsSync(path.join(root, 'home-hosted'))).toBe(false)
    expect(fs.existsSync(path.join(project, 'SKILL.md'))).toBe(false)
    expect(fs.readFileSync(path.join(project, 'data', 'db.sqlite'), 'utf8')).toBe('rows')
  })

  it('unlinks a dangling symlink', () => {
    const home = scratch()
    const root = path.join(home, 'skills')
    fs.mkdirSync(root)
    linkDir(path.join(home, 'gone'), path.join(root, 'home-hosted'))
    expect(removeSkill(root)).toBe(true)
    expect(fs.lstatSync(path.join(root, 'home-hosted'), { throwIfNoEntry: false })).toBeUndefined()
  })
})

describe('skillCommand', () => {
  /** The real platform: PATH separators, shim names and quoting all follow it. */
  const platform = process.platform
  const shim = platform === 'win32' ? 'hh.cmd' : 'hh'
  const command = (pathEnv: string, overrides: Partial<Parameters<typeof skillCommand>[0]> = {}): string => skillCommand({
    home: path.resolve('/home/me/.home-hosted'),
    defaultHome: path.resolve('/home/me/.home-hosted'),
    packageRoot: path.resolve('/opt/pkg/node_modules/home-hosted'),
    execPath: path.resolve('/opt/node 24/bin/node'),
    pathEnv,
    platform,
    ...overrides,
  })

  it('is `hh` when the first `hh` on PATH is a home-hosted shim', () => {
    const bin = scratch()
    fs.writeFileSync(path.join(bin, shim), '#!/bin/sh\nexec node "$basedir/../home-hosted/bin/home-hosted.mjs" "$@"\n')
    expect(hhOnPath(bin, platform)).toBe(true)
    expect(command(bin)).toBe('hh')
  })

  it('falls back to this Node and this package by absolute path, quoting the path with a space', () => {
    const bin = scratch()
    fs.writeFileSync(path.join(bin, shim), '#!/bin/sh\necho some other hh\n')
    expect(hhOnPath(bin, platform)).toBe(false)
    const fallback = command(bin)
    expect(fallback).toContain(path.join(path.resolve('/opt/pkg/node_modules/home-hosted'), 'bin', 'home-hosted.mjs'))
    // The Node path holds a space, so a shell must see it as one word.
    expect(fallback.startsWith(platform === 'win32' ? '"' : '\'')).toBe(true)
  })

  it('carries --home for a panel outside the default home, and honours HHOSTED_INVOCATION', () => {
    expect(command('', { home: path.resolve('/srv/panel'), override: 'npx home-hosted' })).toMatch(/^npx home-hosted --home \S*srv\S*panel/)
  })
})
