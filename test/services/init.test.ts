import type { InitOptions, PackageManager } from '#src/services/init'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { appVersion } from '#src/helpers/version'
import {
  cdCommand,
  detectPackageManager,
  installArgs,
  installCommand,
  isEmptyDir,
  nextSteps,
  PACKAGE_MANAGERS,
  projectGitignore,
  projectManifest,
  projectScripts,
  runCommand,
  scaffold,
} from '#src/services/init'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function tempDir(name = 'hh-init-'): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), name))
  dirs.push(dir)
  return dir
}

function options(overrides: Partial<InitOptions> = {}): InitOptions {
  return { dir: '', name: 'my-servers', pm: 'pnpm', install: false, git: false, ...overrides }
}

describe('scaffold contents', () => {
  it('writes a manifest whose scripts all keep state in the project', () => {
    const manifest = JSON.parse(projectManifest('my-servers')) as {
      name: string
      private: boolean
      engines: { node: string }
      scripts: Record<string, string>
      dependencies: Record<string, string>
    }

    expect(manifest.name).toBe('my-servers')
    expect(manifest.private).toBe(true)
    expect(manifest.engines.node).toBe('>=24.0.0')
    expect(manifest.dependencies['home-hosted']).toBe(`^${appVersion()}`)
    expect(Object.keys(manifest.scripts)).toEqual(Object.keys(projectScripts()))
    for (const command of Object.values(manifest.scripts))
      expect(command).toContain('--home ./state')
  })

  it('ignores state and data, but never the workspace definitions', () => {
    const ignore = projectGitignore()

    expect(ignore).toContain('state/.hh/*')
    expect(ignore).toContain('!state/.hh/settings.json')
    expect(ignore).toContain('!state/.hh/workspaces.json')
    expect(ignore).toContain('!state/.hh/*/settings.json')
    expect(ignore).toContain('!state/.hh/*/servers.config.json')
    expect(ignore).toContain('data/')
  })

  it('actually leaves the workspace definitions trackable, and the secrets ignored', async () => {
    const dir = await tempDir()
    scaffold({ ...options(), dir, install: false, git: false })
    fs.writeFileSync(path.join(dir, '.gitignore'), projectGitignore())
    fs.mkdirSync(path.join(dir, 'state', '.hh', 'default', '.logs'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'state', '.hh', 'workspaces.json'), '{}')
    fs.writeFileSync(path.join(dir, 'state', '.hh', 'default', 'settings.json'), '{}')
    fs.writeFileSync(path.join(dir, 'state', '.hh', 'default', 'servers.config.json'), '{}')
    fs.writeFileSync(path.join(dir, 'state', '.hh', 'default', '.secrets.json'), '{}')
    fs.writeFileSync(path.join(dir, 'state', '.hh', 'default', '.logs', 'web.jsonl'), '')

    execFileSync('git', ['init', '-q'], { cwd: dir })

    const ignored = (file: string): boolean => {
      try {
        execFileSync('git', ['check-ignore', '-q', file], { cwd: dir })
        return true
      }
      catch {
        return false
      }
    }

    expect(ignored('state/.hh/workspaces.json')).toBe(false)
    expect(ignored('state/.hh/default/settings.json')).toBe(false)
    expect(ignored('state/.hh/default/servers.config.json')).toBe(false)
    expect(ignored('state/.hh/default/.secrets.json')).toBe(true)
    expect(ignored('state/.hh/default/.logs/web.jsonl')).toBe(true)
  })

  it('detects the first package manager on PATH, preferring pnpm', () => {
    expect(detectPackageManager(() => true)).toBe('pnpm')
    expect(detectPackageManager(command => command === 'npm')).toBe('npm')
    expect(detectPackageManager(() => false)).toBe('npm')
  })

  it('spells the commands each manager actually takes', () => {
    expect(runCommand('pnpm', 'up')).toBe('pnpm run up')
    expect(runCommand('npm', 'up')).toBe('npm run up')
    expect(installArgs('pnpm')).toEqual(['install'])
    expect(installArgs('npm')).toEqual(['install'])
    expect(installArgs('yarn')).toEqual([])
  })

  it('spells the install command as a package-manager command, not a script', () => {
    expect(installCommand('pnpm')).toBe('pnpm install')
    expect(installCommand('npm')).toBe('npm install')
    expect(installCommand('yarn')).toBe('yarn')
    expect(installCommand('bun')).toBe('bun install')
    for (const pm of PACKAGE_MANAGERS)
      expect(installCommand(pm), pm).not.toContain('run')
  })
})

describe('the Next block init hands over', () => {
  it('installs before it asks anyone to run a project script', () => {
    const steps = nextSteps('pnpm', false, `cd 'proj' && `)
    const install = steps.findIndex(step => step.command !== null && step.command.includes('pnpm install'))
    const up = steps.findIndex(step => step.command !== null && step.command.endsWith('pnpm run up'))

    expect(install, 'the install step must exist when nothing was installed').toBeGreaterThanOrEqual(0)
    expect(install, 'installing must come before running a script').toBeLessThan(up)
    expect(steps[install]!.command).not.toContain('run install')
  })

  it('spells the account step as a command each manager runs, against the project\'s own state', () => {
    const step = (pm: PackageManager): string | null => nextSteps(pm, true, '').find(entry => entry.command?.includes('account create'))!.command
    const args = 'home-hosted account create agent --scope read --home ./state'
    expect(step('pnpm')).toBe(`pnpm exec ${args}`)
    expect(step('npm')).toBe(`npx ${args}`)
    expect(step('yarn')).toBe(`yarn ${args}`)
    expect(step('bun')).toBe(`bunx ${args}`)
  })

  it('omits the install step when the caller already installed', () => {
    const steps = nextSteps('pnpm', true, `cd 'proj' && `)
    expect(steps.some(step => step.command !== null && step.command.includes('install'))).toBe(false)
    expect(steps.filter(step => step.command !== null).length).toBeGreaterThanOrEqual(2)
  })

  it('names the page the panel actually has, not one invented here', () => {
    for (const install of [true, false]) {
      const prose = nextSteps('npm', install, '').filter(step => step.command === null).map(step => step.text)
      const hint = prose.find(text => text.includes('secret'))
      expect(hint, 'the secret hint must survive').toBeDefined()
      expect(hint).toContain('Global settings')
      expect(hint, 'there is no page called Settings').not.toMatch(/(^|[^l]) Settings/)
    }
  })

  it('does not promise a password it cannot know', () => {
    for (const install of [true, false]) {
      for (const step of nextSteps('pnpm', install, '')) {
        expect(step.text, `"${step.text}" names a secret this scaffold did not create`)
          .not
          .toContain('`hh`')
        expect(step.text, 'set-token no longer exists').not.toContain('set-token')
        expect(step.command ?? '', 'set-token no longer exists').not.toContain('set-token')
        expect(step.text).not.toMatch(/default password/i)
      }
    }
    const up = nextSteps('pnpm', true, '').find(step => step.command?.endsWith('pnpm run up'))
    expect(up, 'the up step must survive').toBeDefined()
    expect(up!.text, 'and it says where the secret comes from').toContain('first-run secret')
  })

  it('reaches the project on the first step, and does not repeat the cd', () => {
    const cd = `cd 'my dir' && `
    const commands = nextSteps('npm', false, cd).filter(step => step.command !== null).map(step => step.command!)

    expect(commands[0]!.startsWith(cd), 'the first step must get you there').toBe(true)
    for (const command of commands.slice(1))
      expect(command, 'the cd is not repeated down the list').not.toContain('cd ')
    expect(commands.length).toBeGreaterThan(1)
  })
})

/** Run through a real shell: the quoting rule is a claim about sh, not about a string. */
describe('cdCommand', () => {
  const savedPlatform = process.platform
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: savedPlatform, configurable: true })
  })

  function posixShellAccepts(command: string): boolean {
    try {
      execFileSync('sh', ['-c', command], { stdio: 'ignore' })
      return true
    }
    catch {
      return false
    }
  }

  it('quotes a directory with a space so a real shell runs it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh cd-'))
    dirs.push(dir)
    const command = `${cdCommand(dir)}pwd`
    expect(posixShellAccepts(command), `sh refused: ${command}`).toBe(true)

    // The unquoted form must still be refused, or a tolerant shell would pass everything above.
    expect(posixShellAccepts(`cd ${dir} && pwd`)).toBe(false)
  })

  it('escapes a quote in the directory name instead of ending the string early', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh cd-'))
    dirs.push(dir)
    const quoted = path.join(dir, 'it\'s here')
    fs.mkdirSync(quoted)
    expect(posixShellAccepts(`${cdCommand(quoted)}pwd`), `sh refused: ${cdCommand(quoted)}`).toBe(true)
  })

  it('uses the double quotes cmd.exe understands on Windows, which has no single-quote quoting', () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    expect(cdCommand('C:\\Users\\Ann Lee\\my servers')).toBe('cd "C:\\Users\\Ann Lee\\my servers" && ')
  })
})

describe('scaffold', () => {
  it('creates the project in an empty directory', async () => {
    const parent = await tempDir()
    const dir = path.join(parent, 'my-servers')

    const result = scaffold(options({ dir }))

    expect(result.created).toBe(true)
    expect(result.files).toEqual(['package.json', '.gitignore'])
    expect(fs.existsSync(path.join(dir, 'package.json'))).toBe(true)
    expect(fs.existsSync(path.join(dir, '.gitignore'))).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))).toMatchObject({ name: 'my-servers' })
  })

  it('scaffolds into a directory that only holds a .git', async () => {
    const dir = await tempDir()
    fs.mkdirSync(path.join(dir, '.git'))
    expect(isEmptyDir(dir)).toBe(true)

    expect(scaffold(options({ dir })).files).toHaveLength(2)
  })

  it('refuses to write into a directory that already has files', async () => {
    const dir = await tempDir()
    await fs.promises.writeFile(path.join(dir, 'important.txt'), 'mine')

    expect(() => scaffold(options({ dir }))).toThrow(/not empty/)
    expect(fs.readdirSync(dir)).toEqual(['important.txt'])
  })

  it('refuses a path that is a file', async () => {
    const dir = await tempDir()
    const file = path.join(dir, 'a-file')
    await fs.promises.writeFile(file, '')

    expect(() => scaffold(options({ dir: file }))).toThrow(/not a directory/)
  })
})
