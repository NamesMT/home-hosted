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

  it('reports a write failure instead of throwing into `up`', async () => {
    const { refreshInstalledSkill } = await import('#src/helpers/agent-skill-refresh')
    const claude = seed(path.join(fakeHome, '.claude', 'skills'), agentSkill('0.0.1').content)
    // An older skill sits in a folder that cannot be written to: the refresh gets as far as the
    // write and fails there, which is the case that must not become an `up` failure.
    seed(path.join(fakeHome, '.agents', 'skills'), agentSkill('0.0.1').content)
    const agentsDir = path.join(fakeHome, '.agents', 'skills', 'home-hosted')
    fs.chmodSync(agentsDir, 0o500)

    try {
      const outcome = await refreshInstalledSkill()
      // Root ignores the mode bits; there is nothing to prove in that case, only nothing to fail.
      if (process.getuid?.() !== 0) {
        expect(outcome.error).not.toBeNull()
        // The readable target was still refreshed: one failure does not abandon the rest.
        expect(outcome.refreshed).toContain(claude)
      }
      expect(await refreshInstalledSkill()).toBeDefined()
    }
    finally {
      fs.chmodSync(agentsDir, 0o700)
    }
  })
})
