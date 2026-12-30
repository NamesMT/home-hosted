import type { AgentSkillInput } from '#src/helpers/agent-skill'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderAgentSkill } from '#src/helpers/agent-skill'

/**
 * `home-hosted skills` through `runSkills`, with the home and the skill injected: no test may write
 * into the machine's real skills roots, and a mocked `os.homedir` would arrive too late.
 */
const dirs: string[] = []

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-skills-cli-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

const wanted = (home: string, version = '2.0.0'): AgentSkillInput => ({ version, command: 'hh', home: path.join(home, '.home-hosted'), docs: '/opt/hh/docs' })
const trackedFile = (home: string): string => path.join(home, '.home-hosted', '.hh', 'agent-skills.json')
function context(home: string, skill = wanted(home)): import('#src/cli/skills').SkillsContext {
  return { home, skill, trackedFile: trackedFile(home), ensureDir: dir => void fs.mkdirSync(dir, { recursive: true }) }
}
const agentsFile = (home: string): string => path.join(home, '.agents', 'skills', 'home-hosted', 'SKILL.md')
const claudeFile = (home: string): string => path.join(home, '.claude', 'skills', 'home-hosted', 'SKILL.md')

function seed(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

async function run(flags: import('#src/cli/skills').SkillsFlags, home: string): Promise<{ stdout: string, stderr: string, exitCode: number | null }> {
  const out: string[] = []
  const err: string[] = []
  let exitCode: number | null = null
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => out.push(String(chunk)) > 0)
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => err.push(String(chunk)) > 0)
  vi.spyOn(process, 'exit').mockImplementation((code?: number | string | null) => {
    exitCode = typeof code === 'number' ? code : 0
    throw new Error('__exit__')
  })
  try {
    const { runSkills } = await import('#src/cli/skills')
    await runSkills(flags, context(home))
  }
  catch (error) {
    if (!(error instanceof Error) || error.message !== '__exit__')
      throw error
  }
  finally {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  }
  return { stdout: out.join(''), stderr: err.join(''), exitCode }
}

describe('skills install', () => {
  it('keeps the DSH profile across panel refreshes without changing other installations', async () => {
    const { refreshSkillsOnUp } = await import('#src/cli/skills')
    const home = scratch()
    const dsh = path.join(home, 'custom-harness')
    const root = path.join(dsh, 'skills')
    const file = path.join(root, 'home-hosted', 'SKILL.md')
    vi.stubEnv('DSH_HOME', dsh)
    await run({ target: 'agents', dir: root }, home)
    expect(fs.readFileSync(file, 'utf8')).toBe(renderAgentSkill(wanted(home), true))
    expect(fs.readFileSync(agentsFile(home), 'utf8')).toBe(renderAgentSkill(wanted(home)))
    vi.stubEnv('DSH_HOME', undefined)
    const next = wanted(home, '2.1.0')
    await refreshSkillsOnUp({ ...context(home, next), hint: false })
    expect(fs.readFileSync(file, 'utf8')).toBe(renderAgentSkill(next, true))
    expect(fs.readFileSync(agentsFile(home), 'utf8')).toBe(renderAgentSkill(next))
  })

  it('writes the cross-client and Claude Code roots, and says how agents will reach the panel', async () => {
    const home = scratch()
    const result = await run({}, home)
    expect(fs.readFileSync(agentsFile(home), 'utf8')).toBe(renderAgentSkill(wanted(home)))
    expect(fs.readFileSync(claudeFile(home), 'utf8')).toBe(renderAgentSkill(wanted(home)))
    expect(result.stdout).toContain('installed')
    expect(result.stdout).toContain('Agents reach the panel as: hh')
  })

  it('writes a --dir of the user\'s own, records it, and update and uninstall follow it', async () => {
    const home = scratch()
    const mine = path.join(home, 'my-harness', 'skills')
    await run({ dir: mine }, home)
    const file = path.join(mine, 'home-hosted', 'SKILL.md')
    expect(fs.existsSync(file)).toBe(true)
    expect(fs.existsSync(agentsFile(home))).toBe(false)
    expect(JSON.parse(fs.readFileSync(trackedFile(home), 'utf8'))).toEqual({ dirs: [mine] })

    fs.writeFileSync(file, renderAgentSkill(wanted(home, '1.0.0')))
    await run({ action: 'update' }, home)
    expect(fs.readFileSync(file, 'utf8')).toBe(renderAgentSkill(wanted(home)))

    await run({ action: 'uninstall' }, home)
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.existsSync(trackedFile(home))).toBe(false)
  })

  it('writes nothing on a second run', async () => {
    const home = scratch()
    await run({}, home)
    const before = fs.statSync(agentsFile(home)).mtimeMs
    const result = await run({}, home)
    expect(result.stdout).toContain('is current')
    expect(result.stdout).not.toContain('Agents reach')
    expect(fs.statSync(agentsFile(home)).mtimeMs).toBe(before)
  })

  it('takes targets as repeats or a comma list', async () => {
    const home = scratch()
    const result = await run({ target: ['claude', 'agents,claude'], json: true }, home)
    const document = JSON.parse(result.stdout) as { targets: Array<{ id: string }> }
    expect(document.targets.map(target => target.id)).toEqual(['agents', 'claude'])
  })

  it('prints one JSON document under --json', async () => {
    const home = scratch()
    const result = await run({ json: true }, home)
    const document = JSON.parse(result.stdout) as { action: string, command: string, targets: Array<{ id: string, change: string, written: boolean }> }
    expect(document.action).toBe('install')
    expect(document.command).toBe('hh')
    expect(document.targets.map(target => [target.id, target.change, target.written])).toEqual([['agents', 'install', true], ['claude', 'install', true]])
  })
})

describe('skills update and status', () => {
  it('update rewrites only roots that already hold the skill', async () => {
    const home = scratch()
    seed(claudeFile(home), renderAgentSkill(wanted(home, '1.0.0')))
    await run({ action: 'update' }, home)
    expect(fs.readFileSync(claudeFile(home), 'utf8')).toBe(renderAgentSkill(wanted(home)))
    expect(fs.existsSync(agentsFile(home))).toBe(false)
  })

  it('status reports every root and writes nothing', async () => {
    const home = scratch()
    seed(claudeFile(home), renderAgentSkill(wanted(home, '1.0.0')))
    const result = await run({ action: 'status' }, home)
    expect(result.stdout).toContain('1.0.0 is out of date')
    expect(result.stdout).toContain('not installed')
    expect(fs.existsSync(agentsFile(home))).toBe(false)
    expect(fs.readFileSync(claudeFile(home), 'utf8')).toBe(renderAgentSkill(wanted(home, '1.0.0')))
  })
})

describe('skills uninstall', () => {
  it('removes the skill from every root that has it, and nothing beside it', async () => {
    const home = scratch()
    seed(agentsFile(home), 'x')
    seed(claudeFile(home), 'x')
    const other = path.join(home, '.agents', 'skills', 'other', 'SKILL.md')
    seed(other, 'y')

    const result = await run({ action: 'uninstall' }, home)

    expect(result.stdout.match(/removed/g)).toHaveLength(2)
    expect(fs.existsSync(path.dirname(agentsFile(home)))).toBe(false)
    expect(fs.existsSync(path.dirname(claudeFile(home)))).toBe(false)
    expect(fs.existsSync(other)).toBe(true)
  })
})

describe('skills export', () => {
  it('writes one untracked copy into the directory it is given', async () => {
    const home = scratch()
    const out = path.join(home, 'export')
    const result = await run({ action: 'export', path: out }, home)
    expect(fs.readFileSync(path.join(out, 'home-hosted', 'SKILL.md'), 'utf8')).toBe(renderAgentSkill(wanted(home)))
    expect(fs.existsSync(trackedFile(home))).toBe(false)
    expect(fs.existsSync(agentsFile(home))).toBe(false)
    expect(result.stdout).toContain('exported')
  })

  it('prints the skill with -, writing nothing', async () => {
    const home = scratch()
    const result = await run({ action: 'export', path: '-' }, home)
    expect(result.stdout).toBe(renderAgentSkill(wanted(home)))
    expect(fs.readdirSync(home)).toEqual([])
  })
})

describe('skills refusals', () => {
  it('refuses an unknown action or target on stderr, exits 1 and writes nothing', async () => {
    for (const flags of [{ action: 'nope' }, { target: 'cursor' }, { action: 'install', target: 'agents,nope', json: true }, { action: 'export' }, { action: 'export', path: 'x', target: 'agents' }, { action: 'install', path: 'x' }]) {
      const home = scratch()
      const result = await run(flags, home)
      expect(result.exitCode, JSON.stringify(flags)).toBe(1)
      expect(result.stdout).toBe('')
      expect(result.stderr).toMatch(/error/)
      expect(fs.readdirSync(home)).toEqual([])
    }
  })
})

describe('refreshSkillsOnUp', () => {
  it('suggests installing where no skill is, naming Claude Code when only its root is missing', async () => {
    const { refreshSkillsOnUp } = await import('#src/cli/skills')
    const home = scratch()
    expect((await refreshSkillsOnUp({ ...context(home), hint: true })).join('\n')).toContain('coding agents will not find this panel')

    seed(agentsFile(home), renderAgentSkill(wanted(home)))
    expect((await refreshSkillsOnUp({ ...context(home), hint: true })).join('\n')).toContain('Claude Code will not find this panel')
    expect(await refreshSkillsOnUp({ ...context(home), hint: false })).toEqual([])
    expect(fs.existsSync(claudeFile(home))).toBe(false)
  })

  it('refreshes an installed skill and says so', async () => {
    const { refreshSkillsOnUp } = await import('#src/cli/skills')
    const home = scratch()
    seed(agentsFile(home), renderAgentSkill(wanted(home, '1.0.0')))
    const notes = await refreshSkillsOnUp({ ...context(home), hint: true })
    expect(notes.filter(note => note.includes('refreshed the agent skill'))).toHaveLength(1)
    expect(fs.readFileSync(agentsFile(home), 'utf8')).toBe(renderAgentSkill(wanted(home)))
  })
})
