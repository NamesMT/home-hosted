import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { isWsl } from '#src/providers/wsl-temperature'
import { stripComments } from '../helpers/strip-comments'

const root = fileURLToPath(new URL('../..', import.meta.url))
const onWsl = isWsl()

const programData = `C:\\ProgramData\\hh-refusal-test-${process.pid}`
const guestData = path.join('/mnt/c/ProgramData', `hh-refusal-test-${process.pid}`)
const scratch: string[] = []

function scratchDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  scratch.push(dir)
  return dir
}

afterAll(() => {
  fs.rmSync(guestData, { recursive: true, force: true })
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function fakePowershell(): string {
  const dir = scratchDir('hh-fake-ps-')
  fs.writeFileSync(path.join(dir, 'powershell.exe'), [
    '#!/bin/sh',
    `# ProgramData lookup only; every other invocation prints nothing, like a helper with no library.`,
    `case "$*" in`,
    `  *env:ProgramData*) printf '%s\\n' "${programData}";;`,
    'esac',
    'exit 0',
    '',
  ].join('\n'), { mode: 0o755 })
  return dir
}

function runSetup(home: string, pathPrefix: string): Promise<{ code: number | null, stdout: string, stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src', 'cli.ts'), 'setup-temp', '--wsl', '--no-download', '--home', home], {
      cwd: root,
      env: { ...process.env, HHOSTED_HOME: home, PATH: `${pathPrefix}${path.delimiter}${process.env.PATH ?? ''}`, NO_COLOR: '1' },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => { stdout += chunk })
    child.stderr.on('data', (chunk: string) => { stderr += chunk })
    child.once('close', code => resolve({ code, stdout, stderr }))
  })
}

describe('setup-temp reports a failed probe as one refusal', () => {
  it.runIf(onWsl)('names the reason the helper did not answer, on stderr alone', async () => {
    const home = scratchDir('hh-setup-refusal-')
    const result = await runSetup(home, fakePowershell())

    expect(result.code, 'a helper that does not answer is a failure').toBe(1)
    expect(result.stderr).toContain('not set up')
    expect(result.stderr, 'the probe\'s own reason must survive the refusal').toContain('printed no number')
    expect(result.stderr, 'the refusal says what it left alone').toContain('left unchanged')
    expect(result.stdout).not.toContain('printed no number')
    expect(result.stdout).not.toContain('not set up')
  }, 180_000)
})

describe('no CLI file reads a refusal as a value', () => {
  /** `fail(` is a statement only after a `;`, `}`, `)` or `else`; `${` is not a `{`. */
  function isStatementPosition(prefix: string): boolean {
    const trimmed = prefix.trimEnd()
    if (trimmed.length === 0 || /\bfunction\s*$/.test(trimmed))
      return true
    const last = trimmed.at(-1)
    if (last === '{')
      return trimmed.at(-2) !== '$'
    return last === ';' || last === '}' || last === ')' || /\belse\s*$/.test(trimmed)
  }

  function expressionUses(source: string, file: string): string[] {
    const found: string[] = []
    const text = stripComments(source, file)
    for (const [index, line] of text.split('\n').entries()) {
      let at = line.indexOf('fail(')
      while (at !== -1) {
        if (!isStatementPosition(line.slice(0, at)))
          found.push(`${file}:${index + 1}: ${line.trim()}`)
        at = line.indexOf('fail(', at + 1)
      }
    }
    return found
  }

  it('finds no refusal used where a value is expected', () => {
    const files = [
      ...fs.readdirSync(path.join(root, 'src', 'cli')).filter(name => name.endsWith('.ts')).map(name => path.join(root, 'src', 'cli', name)),
      path.join(root, 'src', 'cli.ts'),
    ]
    const offenders = files.flatMap(file => expressionUses(fs.readFileSync(file, 'utf8'), path.relative(root, file)))
    expect(offenders).toEqual([])
  })
})
