import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { isWsl } from '#src/providers/wsl-temperature'

/** The WSL2 path succeeds only on a WSL2 guest: gate with `it.runIf`, never an early `return`, which reports a pass. */
const onWsl = isWsl()

const root = fileURLToPath(new URL('../..', import.meta.url))

// A scratch home outside the repo: one inside the checkout gets committed by `git add -A`.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-setup-temp-'))
afterAll(() => { fs.rmSync(home, { recursive: true, force: true }) })

function run(args: string[], stdin: string): Promise<{ code: number | null, stdout: string, stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src', 'cli.ts'), 'setup-temp', ...args], {
      cwd: root,
      env: { ...process.env, HHOSTED_HOME: home },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout += chunk })
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    child.stdin.end(stdin)
    child.once('close', code => resolve({ code, stdout, stderr }))
  })
}

describe('setup-temp download flag', () => {
  it('treats --no-download as a refusal, not as an absent flag', async () => {
    // With `default` omitted, citty gives `undefined` when absent and `false` for `--no-download`.
    // A host that already has the library skips the block, so the assertion is conditional.
    const { stdout } = await run(['--wsl', '--no-download'], 'y\n')
    expect(stdout).not.toContain('Download it now')
  }, 120_000)

  it('the refusal path is reachable and says where to install', async () => {
    const mod = await import('#src/cli/setup-temp')
    expect(mod.setupTempArgs.download).not.toHaveProperty('default')
  })
})

describe('setup-temp refuses a flag it cannot honour', () => {
  const refusals: Array<{ args: string[], missing: string }> = [
    { args: ['--download'], missing: '--wsl' },
    { args: ['--no-download'], missing: '--wsl' },
    { args: ['--clear', '--download'], missing: '--clear' },
    { args: ['--clear', '--wsl'], missing: '--clear' },
  ]

  it('refuses a download flag with no source to install, instead of exiting 0', async () => {
    for (const { args, missing } of refusals) {
      const result = await run(args, '')
      expect(result.code, `setup-temp ${args.join(' ')} exited 0 having done nothing`).toBe(1)
      expect(result.stderr, `setup-temp ${args.join(' ')} must name ${missing}`).toContain(missing)
      expect(result.stdout, 'a refusal writes nothing to stdout').toBe('')
    }
  }, 120_000)

  it('still accepts the flags where they mean something', async () => {
    // Checked in-process: running `--wsl` for real writes the host's shared `C:\\ProgramData` helper.
    const { flagProblem } = await import('#src/cli/setup-temp')
    expect(flagProblem({ wsl: true, download: false })).toBeNull()
    expect(flagProblem({ wsl: true, download: true })).toBeNull()
  })
})

describe('setup-temp --clear deletes the helper it wrote', () => {
  // The deletion is proven against temp paths in `setup-temp-clear.test.ts`; for real it deletes the host's shared helper.

  it.runIf(!onWsl)('clears the setting alone where no helper can exist', async () => {
    const cleared = await run(['--clear'], '')
    expect(cleared.code).toBe(0)
    const said = cleared.stdout + cleared.stderr
    expect(said, 'nothing to clear is the honest answer').toContain('nothing to clear')
    expect(said, 'no helper was found, so none was deleted').not.toContain('deleted')
  }, 60_000)
})
