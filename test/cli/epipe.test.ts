import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-epipe-'))

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

function bigLog(): string {
  const dir = path.join(home, '.hh', '.logs')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'home-hosted.log')
  fs.writeFileSync(file, `${Array.from({ length: 20_000 }, (_, index) => `line ${index} ${'x'.repeat(80)}`).join('\n')}\n`)
  return file
}

function runPiped(args: string[], keep: number): Promise<{ code: number | null, stdout: string, stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src', 'cli.ts'), ...args], {
      cwd: root,
      env: { ...process.env, HHOSTED_HOME: home, HHOSTED_PROJECT: home },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    let seen = 0
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      seen += chunk.length
      if (seen >= keep)
        child.stdout.destroy()
    })
    child.once('close', code => resolve({ code, stdout, stderr }))
  })
}

describe('a reader that hangs up early', () => {
  it('exits quietly instead of dying of an unhandled EPIPE', async () => {
    bigLog()
    const result = await runPiped(['logs', '--lines', 'all'], 200)
    expect(result.stderr).not.toContain('EPIPE')
    expect(result.stderr).not.toContain('Unhandled')
    expect(result.code, result.stderr).toBe(0)
  })
})

/** Asserted from source: no CI runner has an old Node, and `npx` does not check `engines`. */
describe('the CLI checks the runtime version', () => {
  it('refuses a Node below the floor, naming the version found', () => {
    const source = fs.readFileSync(path.join(root, 'src', 'cli.ts'), 'utf8')
    expect(source, 'the floor must be read from the running Node, not assumed').toContain('process.versions.node')
    expect(source, 'a refusal has to exit non-zero').toMatch(/process\.exit\(1\)/)
    expect(source, 'the message must name the version found').toMatch(/needs Node \$\{|and this is Node/)
    expect(source, 'the guard is never invoked').toMatch(/^\s+assertNodeFloor\(\)$/m)
  })
})
