import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSkill } from '#src/helpers/agent-skill'

/**
 * `home-hosted skills` driven through `runSkills` with a throwaway home and the real outputs
 * captured, so the flags, the refusals and the printed plan are all covered — not just the module
 * underneath them.
 *
 * The home is passed in, never mocked: `runSkills(flags, home)` is the seam, so no test can write
 * into the machine's real `~/.agents/skills`. (A `os.homedir` spy does not work here — the installer
 * is already loaded by the time a test installs it, and calling it would edit the live home.)
 */

const dirs: string[] = []

function throwaway(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-skills-cli-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

interface Captured {
  stdout: string
  stderr: string
  exitCode: number | null
}

async function run(flags: Parameters<typeof import('#src/cli/skills').runSkills>[0], fakeHome = throwaway()): Promise<Captured> {
  const out: string[] = []
  const err: string[] = []
  let exitCode: number | null = null
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out.push(String(chunk))
    return true
  })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    err.push(String(chunk))
    return true
  })
  // `runSkills` exits 1 on a refusal; capture it rather than ending the worker.
  vi.spyOn(process, 'exit').mockImplementation((code?: number | string | null) => {
    exitCode = typeof code === 'number' ? code : 0
    throw new Error(`__exit ${exitCode}__`)
  })
  try {
    const { runSkills } = await import('#src/cli/skills')
    await runSkills(flags, fakeHome)
  }
  catch (error) {
    if (!(error instanceof Error) || !error.message.startsWith('__exit'))
      throw error
  }
  finally {
    vi.restoreAllMocks()
  }
  return { stdout: out.join(''), stderr: err.join(''), exitCode }
}

const agentsFile = (home: string): string => path.join(home, '.agents', 'skills', 'home-hosted', 'SKILL.md')
const claudeFile = (home: string): string => path.join(home, '.claude', 'skills', 'home-hosted', 'SKILL.md')

describe('skills install', () => {
  it('writes the cross-client folder by default and says what it did', async () => {
    const home = throwaway()
    const result = await run({}, home)
    expect(result.exitCode).toBeNull()
    expect(fs.existsSync(agentsFile(home))).toBe(true)
    expect(fs.existsSync(claudeFile(home))).toBe(false)
    expect(result.stdout).toContain('install')
    expect(result.stdout).toContain(agentsFile(home))
    expect(result.stdout).toContain('skills uninstall')
  })

  it('writes nothing on a second run, and says so', async () => {
    const home = throwaway()
    await run({}, home)
    const before = fs.statSync(agentsFile(home)).mtimeMs
    const again = await run({}, home)
    expect(fs.statSync(agentsFile(home)).mtimeMs).toBe(before)
    expect(again.stdout).toContain('current')
  })

  it('refreshes a skill an older release wrote', async () => {
    const home = throwaway()
    fs.mkdirSync(path.dirname(agentsFile(home)), { recursive: true })
    fs.writeFileSync(agentsFile(home), agentSkill('0.0.1').content)
    const result = await run({ action: 'update' }, home)
    expect(result.stdout).toContain('0.0.1')
    expect(fs.readFileSync(agentsFile(home), 'utf8')).not.toContain('version: "0.0.1"')
  })

  it('takes more than one target', async () => {
    const home = throwaway()
    await run({ target: ['agents', 'claude'] }, home)
    expect(fs.existsSync(agentsFile(home))).toBe(true)
    expect(fs.existsSync(claudeFile(home))).toBe(true)
  })

  it('accepts a comma list and ignores repeats', async () => {
    const home = throwaway()
    await run({ target: 'claude,claude,agents' }, home)
    expect(fs.existsSync(agentsFile(home))).toBe(true)
    expect(fs.existsSync(claudeFile(home))).toBe(true)
  })

  it('writes one JSON document under --json', async () => {
    const home = throwaway()
    const result = await run({ json: true }, home)
    const document = JSON.parse(result.stdout) as { action: string, version: string, targets: Array<{ id: string, change: string, file: string }> }
    expect(document.action).toBe('install')
    expect(document.targets).toHaveLength(1)
    expect(document.targets[0]!.change).toBe('install')
    expect(document.targets[0]!.file).toBe(agentsFile(home))
    expect(result.stdout.trimEnd().split('\n').at(-1)).toBe('}')
  })
})

describe('skills uninstall', () => {
  it('removes our folder and leaves the skills root, and its other skills, in place', async () => {
    const home = throwaway()
    await run({}, home)
    const otherSkill = path.join(home, '.agents', 'skills', 'other-skill', 'SKILL.md')
    fs.mkdirSync(path.dirname(otherSkill), { recursive: true })
    fs.writeFileSync(otherSkill, '---\nname: other-skill\n---\n')

    const result = await run({ action: 'uninstall' }, home)

    expect(result.stdout).toContain('removed')
    expect(fs.existsSync(path.dirname(agentsFile(home)))).toBe(false)
    expect(fs.existsSync(otherSkill)).toBe(true)
  })

  it('accepts --uninstall as the same thing', async () => {
    const home = throwaway()
    await run({}, home)
    await run({ uninstall: true }, home)
    expect(fs.existsSync(agentsFile(home))).toBe(false)
  })

  it('says there was nothing to remove, rather than failing', async () => {
    const result = await run({ action: 'uninstall' })
    expect(result.exitCode).toBeNull()
    expect(result.stdout).toContain('nothing to remove')
  })
})

describe('skills refusals', () => {
  it('refuses an unknown action, naming the three that exist, and writes nothing', async () => {
    const home = throwaway()
    const result = await run({ action: 'rm -rf' }, home)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('skills uninstall')
    expect(fs.existsSync(agentsFile(home))).toBe(false)
  })

  it('refuses an unknown target, listing the real ones, and writes nothing', async () => {
    const home = throwaway()
    const result = await run({ target: 'cursor' }, home)
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('cursor')
    expect(result.stderr).toContain('agents')
    expect(fs.existsSync(agentsFile(home))).toBe(false)
  })

  it('refuses --uninstall beside an explicit update action', async () => {
    const result = await run({ action: 'update', uninstall: true })
    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('opposite')
  })

  it('refuses a --json caller with a non-zero exit, so a script can tell nothing was written', async () => {
    const home = throwaway()
    const result = await run({ target: 'nope', json: true }, home)
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
  })
})

describe('skillsHintText', () => {
  const fileIn = (home: string): string => path.join(home, '.agents', 'skills', 'home-hosted', 'SKILL.md')

  it('suggests installing when nothing is installed', async () => {
    const { skillsHintText } = await import('#src/cli/skills')
    const home = throwaway()
    const line = await skillsHintText(home)
    expect(line).toContain('skills')
    expect(line).toContain('will not know')
  })

  it('says nothing once a current skill is installed', async () => {
    const { skillsHintText } = await import('#src/cli/skills')
    const { appVersion } = await import('#src/helpers/version')
    const home = throwaway()
    fs.mkdirSync(path.dirname(fileIn(home)), { recursive: true })
    fs.writeFileSync(fileIn(home), agentSkill(appVersion()).content)
    expect(await skillsHintText(home)).toBeNull()
  })

  it('asks for a refresh, not an install, when the installed skill is stale', async () => {
    const { skillsHintText } = await import('#src/cli/skills')
    const home = throwaway()
    fs.mkdirSync(path.dirname(fileIn(home)), { recursive: true })
    fs.writeFileSync(fileIn(home), agentSkill('0.0.1').content)
    const line = await skillsHintText(home)
    expect(line).toContain('older release')
    expect(line).toContain('refreshes')
  })

  it('is not fooled by a skill in one client folder only', async () => {
    // `--target claude` is a deliberate choice; the person is not nagged about the other root.
    const { skillsHintText } = await import('#src/cli/skills')
    const home = throwaway()
    const claude = path.join(home, '.claude', 'skills', 'home-hosted', 'SKILL.md')
    fs.mkdirSync(path.dirname(claude), { recursive: true })
    fs.writeFileSync(claude, agentSkill('0.0.1').content)
    expect(await skillsHintText(home)).toContain('will not know')
  })
})

describe('actionFromFlags / targetsFromFlags', () => {
  it('defaults to install and the default target', async () => {
    const { actionFromFlags, targetsFromFlags } = await import('#src/cli/skills')
    expect(actionFromFlags({})).toEqual({ action: 'install', error: null })
    expect(targetsFromFlags(undefined)).toEqual({ ids: null, error: null })
    expect(targetsFromFlags('')).toEqual({ ids: null, error: null })
    expect(targetsFromFlags(['agents', 'claude'])).toEqual({ ids: ['agents', 'claude'], error: null })
  })

  it('refuses a target it does not have a root for', async () => {
    const { targetsFromFlags } = await import('#src/cli/skills')
    expect(targetsFromFlags('cursor').ids).toBeNull()
    expect(targetsFromFlags('cursor').error).toContain('cursor')
    expect(targetsFromFlags(['agents', 'cursor']).error).toContain('cursor')
  })
})
