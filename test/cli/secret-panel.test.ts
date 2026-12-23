import { expect, it } from 'vitest'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { runCli, routes, writeRuntime } = await cliPanelFixture()

it('names the workspace on every request: without one, a panel uses its first', async () => {
  const { url, asked } = await routes({
    '/_hh/servers': { body: { servers: [{ id: 'app', config: { secretEnv: ['KEY'] } }] } },
    '/_hh/servers/secrets/app': { body: { ok: true } },
  })
  writeRuntime(url)
  for (const args of [['secret', 'unset', 'app', 'KEY', '-w', 'default'], ['secret', 'ls', 'app', '-w', 'default']])
    await runCli(args)
  const about = asked.filter(request => /servers|jobs/.test(request))
  expect(about.length).toBeGreaterThanOrEqual(3)
  expect(about.filter(request => !request.includes('workspace=default'))).toEqual([])
})
