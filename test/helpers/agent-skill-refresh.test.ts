import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSkill } from '#src/helpers/agent-skill'

/**
 * The refresh is the riskiest part: it writes into the user's home without being asked. These tests
 * pin the one guarantee that makes that acceptable — it never *installs*, only refreshes what the
 * person already put there — and that it never throws into `up`.
 */

const dirs: string[] = []
let fakeHome = ''

function home(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-skill-refresh-'))
  dirs.push(dir)
  return dir
}

beforeEach(() => {
  fakeHome = home()
  // `skillTargets()` reads os.homedir(); redirect it so no test can ever touch the real one.
  vi.spyOn(os, 'homedir').mockReturnValue(fakeHome)
})

afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/** Seed one target's SKILL.md. */
function seed(root: string, content: string): string {
  const file = path.join(root, 'home-hosted', 'SKILL.md')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  return file
}

describe('refreshInstalledSkill', () => {
  it('installs nothing when nothing is installed', async () => {
    const { refreshInstalledSkill } = await import('#src/helpers/agent-skill-refresh')
    const outcome = await refreshInstalledSkill()

    expect(outcome.refreshed).toEqual([])
    expect(outcome.error).toBeNull()
    // The whole home stays untouched — not even an empty `.agents` directory is created.
    expect(fs.readdirSync(fakeHome)).toEqual([])
  })

  it('refreshes an older skill that is already there', async () => {
    const { refreshInstalledSkill } = await import('#src/helpers/agent-skill-refresh')
    const file = seed(path.join(fakeHome, '.agents', 'skills'), agentSkill('0.0.1').content)

    const outcome = await refreshInstalledSkill()

    expect(outcome.refreshed).toEqual([file])
    const written = fs.readFileSync(file, 'utf8')
    expect(written).not.toContain('version: "0.0.1"')
    expect(written).toBe(agentSkill((await import('#src/helpers/version')).appVersion()).content)
  })

  it('leaves a current skill byte-for-byte alone', async () => {
    const { refreshInstalledSkill } = await import('#src/helpers/agent-skill-refresh')
    const { appVersion } = await import('#src/helpers/version')
    const file = seed(path.join(fakeHome, '.agents', 'skills'), agentSkill(appVersion()).content)
    const before = fs.statSync(file).mtimeMs

    const outcome = await refreshInstalledSkill()

    expect(outcome.refreshed).toEqual([])
    expect(outcome.kept).toEqual([file])
    expect(fs.statSync(file).mtimeMs).toBe(before)
  })

  it('never downgrades a skill a newer install wrote', async () => {
    const { refreshInstalledSkill } = await import('#src/helpers/agent-skill-refresh')
    const newer = agentSkill('999.0.0').content
    const file = seed(path.join(fakeHome, '.agents', 'skills'), newer)

    await refreshInstalledSkill()

    expect(fs.readFileSync(file, 'utf8')).toBe(newer)
  })

  it('repairs a skill whose version cannot be ordered', async () => {
    const { refreshInstalledSkill } = await import('#src/helpers/agent-skill-refresh')
    const file = seed(path.join(fakeHome, '.agents', 'skills'), '---\nname: home-hosted\n---\nold body\n')

    const outcome = await refreshInstalledSkill()

    expect(outcome.refreshed).toEqual([file])
    expect(fs.readFileSync(file, 'utf8')).toContain('metadata:')
  })

  it('does write in dryRun, so a caller can report before changing anything', async () => {
    const { refreshInstalledSkill } = await import('#src/helpers/agent-skill-refresh')
    const old = agentSkill('0.0.1').content
    const file = seed(path.join(fakeHome, '.agents', 'skills'), old)

    const outcome = await refreshInstalledSkill({ dryRun: true })

    expect(outcome.refreshed).toEqual([file])
    expect(fs.readFileSync(file, 'utf8')).toBe(old)
  })

  it('touches only targets that already hold the skill', async () => {
    const { refreshInstalledSkill } = await import('#src/helpers/agent-skill-refresh')
    const claude = seed(path.join(fakeHome, '.claude', 'skills'), agentSkill('0.0.1').content)

    const outcome = await refreshInstalledSkill()

    // `.claude` had one, so it is refreshed; `.agents` had none, so it is still absent.
    expect(outcome.refreshed).toEqual([claude])
    expect(fs.existsSync(path.join(fakeHome, '.agents'))).toBe(false)
  })

  it('treats an unreadable skill file as absent, and still refreshes the others', async () => {
    // A directory where SKILL.md should be cannot be read, so this target is no longer "ours to
    // refresh" — it is skipped, not reported as a failure. The other target is still refreshed,
    // which is the property that matters: one odd root does not abandon the rest.
    //
    // Not a read-only directory mode: Windows ignores `chmod`, so that fixture would prove nothing
    // there, and the assertion would have been skipped on the platform that never ran it.
    const { refreshInstalledSkill } = await import('#src/helpers/agent-skill-refresh')
    const claude = seed(path.join(fakeHome, '.claude', 'skills'), agentSkill('0.0.1').content)
    const agentsFile = path.join(fakeHome, '.agents', 'skills', 'home-hosted', 'SKILL.md')
    fs.mkdirSync(agentsFile, { recursive: true })

    const outcome = await refreshInstalledSkill()

    expect(outcome.error).toBeNull()
    expect(outcome.refreshed).toEqual([claude])
  })

  /**
   * POSIX only, and skipped where it cannot run rather than passing without running: Windows ignores
   * the mode bits, so a read-only directory there does not fail the write at all. Root bypasses the
   * permission too, so the uid is part of the condition.
   */
  it.runIf(process.platform !== 'win32' && process.getuid?.() !== 0)('reports a failed write rather than throwing into `up`', async () => {
    const { refreshInstalledSkill } = await import('#src/helpers/agent-skill-refresh')
    const claude = seed(path.join(fakeHome, '.claude', 'skills'), agentSkill('0.0.1').content)
    const agentsDir = path.join(fakeHome, '.agents', 'skills', 'home-hosted')
    fs.mkdirSync(agentsDir, { recursive: true })
    fs.writeFileSync(path.join(agentsDir, 'SKILL.md'), agentSkill('0.0.1').content)
    // An older skill in a folder nothing can be written to: the refresh reaches the write and fails.
    fs.chmodSync(agentsDir, 0o500)

    try {
      const outcome = await refreshInstalledSkill()
      // Reported, never thrown — and the other target was refreshed anyway.
      expect(outcome.error).not.toBeNull()
      expect(outcome.refreshed).toContain(claude)
    }
    finally {
      fs.chmodSync(agentsDir, 0o700)
    }
  })
})
