import { execFile } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))

/** What a command must not pay for before it knows it needs it. */
const HEAVY = ['arktype', '@zip.js/zip.js', 'hono', '@namesmt/utils']

/** Commands an agent or a person runs often. Each may still load a schema later, on a path that needs one. */
const LIGHT = ['cli/ls', 'cli/status', 'cli/panel-state', 'cli/server-ref', 'cli/logs', 'cli/usage', 'cli/server', 'cli/restart', 'cli/down', 'cli/up', 'cli/job', 'cli/server-config', 'cli/workspace', 'cli/secret', 'cli/account', 'cli/token', 'cli/skills', 'cli/backup', 'config/workspace-ids']

it('imports no schema, zip or server library for the everyday commands', async () => {
  const script = `
    const { registerHooks } = await import('node:module')
    const heavy = ${JSON.stringify(HEAVY)}
    let current = ''
    registerHooks({ resolve(specifier, context, next) {
      if (heavy.some(name => specifier === name || specifier.startsWith(name + '/')))
        process.stdout.write(current + ' loads ' + specifier + '\\n')
      return next(specifier, context)
    } })
    for (current of ${JSON.stringify(LIGHT)})
      await import(${JSON.stringify(`file://${path.join(root, 'src')}/`)} + current + '.ts')
    process.stdout.write('done')`
  const { stdout } = await promisify(execFile)(process.execPath, ['--import=tsx', '--input-type=module', '-e', script], { cwd: root })
  expect(stdout).toBe('done')
}, 30_000)
