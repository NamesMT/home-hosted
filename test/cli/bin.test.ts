import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))
const bin = path.join(root, 'bin', 'home-hosted.mjs')
const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-bin-'))
  dirs.push(dir)
  return dir
}

function runBin(args: string[], options: { cwd: string, built: boolean }): { status: number | null, stdout: string, stderr: string } {
  const dist = path.join(root, 'dist')
  const stash = `${dist}.bin-test-stash`
  const hadDist = fs.existsSync(dist)

  if (!options.built && hadDist) {
    fs.renameSync(dist, stash)
  }
  try {
    const result = spawnSync(process.execPath, [bin, ...args], {
      cwd: options.cwd,
      encoding: 'utf8',
      env: { ...process.env, HHOSTED_HOME: options.cwd },
      timeout: 120_000,
    })
    return { status: result.status, stdout: result.stdout, stderr: result.stderr }
  }
  finally {
    if (!options.built && hadDist)
      fs.renameSync(stash, dist)
  }
}

describe('the published bin', () => {
  it('runs the built CLI from a directory that is not the repository root', () => {
    const cwd = tempDir()
    const result = runBin(['logs'], { cwd, built: true })

    expect(result.stderr, result.stderr).not.toContain('ERR_MODULE_NOT_FOUND')
    expect(result.stdout).toContain('no output yet')
    expect(result.status, result.stderr).toBe(0)
  })

  /** `up --print-config`, not `logs`: it loads the whole module graph and exits without serving. */
  it('falls back to the TypeScript sources when there is no build', () => {
    const cwd = tempDir()
    const result = runBin(['up', '--print-config'], { cwd, built: false })

    expect(result.stderr, result.stderr).not.toContain('is not supported resolving ES modules')
    expect(result.stderr, result.stderr).not.toContain('ERR_MODULE_NOT_FOUND')
    expect(result.stdout).toContain('"servers"')
    expect(result.status, result.stderr).toBe(0)
  })

  it('runs logs through the sources fallback as well', () => {
    const cwd = tempDir()
    const result = runBin(['logs'], { cwd, built: false })

    expect(result.stderr, result.stderr).not.toContain('ERR_MODULE_NOT_FOUND')
    expect(result.stdout).toContain('no output yet')
    expect(result.status, result.stderr).toBe(0)
  })

  /** `up` re-spawns the daemon in the project dir, so `#src` resolves from a foreign cwd. */
  it('starts the daemon when the sources entry runs from a foreign cwd', () => {
    const cwd = tempDir()
    // A `file://` URL: the ESM loader refuses a Windows `D:\...` path, and bare `tsx` cannot resolve from a foreign cwd.
    const entry = ['--import', pathToFileURL(path.join(root, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href, path.join(root, 'src', 'cli.ts')]
    const env = { ...process.env, HHOSTED_HOME: cwd, HHOSTED_PROJECT: cwd }

    const up = spawnSync(process.execPath, [...entry, 'up', '--home', cwd, '--port', '6395', '--no-autostart'], {
      cwd,
      encoding: 'utf8',
      timeout: 120_000,
      env,
    })

    expect(up.stderr, up.stderr).not.toContain('is not supported resolving ES modules')
    expect(up.stdout + up.stderr).toContain('is up')

    // Bring it back down; the child is detached, so this is the only thing that stops it.
    spawnSync(process.execPath, [...entry, 'down', '--home', cwd], { cwd, encoding: 'utf8', timeout: 60_000, env })
  })

  it('reports the curated help through the bin, as a user would see it', () => {
    const cwd = tempDir()
    const result = runBin(['--help'], { cwd, built: true })

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('home-hosted')
    expect(result.stdout).toContain('logs')
  })
})
