import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { registerPanel } from '#src/helpers/discovery'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { home, runCli, writeRuntime } = await cliPanelFixture()

it('finds the live panel across homes without exposing the runtime token', async () => {
  const url = 'http://127.0.0.1:6100'
  writeRuntime(url)
  const file = path.join(home, '.hh', 'run.json')
  registerPanel(JSON.parse(fs.readFileSync(file, 'utf8')), fileURLToPath(new URL('../../src/cli.ts', import.meta.url)))
  const result = await runCli(['--home', path.join(home, 'other'), 'discover', '--json'])
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).not.toContain('local-token')
  const [panel] = JSON.parse(result.stdout).panels
  expect(panel.url).toBe(url)
  const [command, ...args] = panel.argv
  const invoke = (...words: string[]) => execFileSync(command, [...args, ...words], { cwd: path.dirname(home), encoding: 'utf8' })
  expect(invoke('settings', '--help')).toContain('Commands for settings')
  expect(JSON.parse(invoke('status', '--json')).dataRoot).toBe(home)
  writeRuntime(url, undefined, { startedAt: 1 })
  expect(JSON.parse((await runCli(['discover'])).stdout).panels).toEqual([])
})
