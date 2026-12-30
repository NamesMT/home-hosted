import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { expect, it } from 'vitest'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { home, controlPort, runCli } = await cliPanelFixture()

/** A second home that lists `servers`, recorded as the one that started this panel. */
function parent(servers: unknown[]): string {
  const root = path.join(home, 'parent')
  fs.mkdirSync(path.join(root, '.hh', 'default'), { recursive: true })
  fs.writeFileSync(path.join(root, '.hh', 'default', 'servers.config.json'), JSON.stringify({ servers }))
  fs.writeFileSync(path.join(home, '.hh', 'settings.json'), JSON.stringify({ control: { port: controlPort, host: 'local' } }))
  fs.writeFileSync(path.join(home, '.hh', 'parent-panel.json'), JSON.stringify({ home: root }))
  return root
}

const status = async (): Promise<string> => (await runCli(['service', 'status'])).stdout

it('`service status` names the panel that starts this one, only with an autostart entry on its port', async () => {
  const entry = { id: 'inner', command: process.execPath, port: controlPort, autostart: true }
  const root = parent([entry])
  expect(await status()).toContain(`the panel at ${root} starts this one as "inner"`)
  // Started by hand from a terminal inside another server: the record alone proves nothing.
  for (const servers of [[], [entry, { ...entry, id: 'also-inner' }], [{ ...entry, port: controlPort - 1 }], [{ ...entry, autostart: false }], [{ ...entry, enabled: false }]]) {
    parent(servers)
    expect(await status()).toContain('not installed')
  }
})
