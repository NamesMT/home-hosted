import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { parseServersFile } from '#src/config/parse'
import { serverPatchSchema, serverSchema } from '#src/shared/contracts'

describe('the deploy schema', () => {
  it('accepts ordered steps, each a command with args, cwd and a timeout', () => {
    const entry = {
      id: 'web',
      command: 'node',
      deploy: {
        steps: [
          { command: 'git', args: ['pull'] },
          { command: 'pnpm', args: ['install'], cwd: '/srv/web', timeoutMs: 60000 },
        ],
      },
    }
    expect(serverSchema(entry) instanceof type.errors).toBe(false)
  })

  it('defaults every step field, and `restart` to true', () => {
    const parsed = serverSchema({ id: 'web', command: 'node', deploy: { steps: [{ command: 'make' }] } }) as {
      deploy: { steps: Array<{ args: string[], timeoutMs: number }>, restart: boolean }
    }
    expect(parsed.deploy.steps[0]!.args).toEqual([])
    expect(parsed.deploy.steps[0]!.timeoutMs).toBeGreaterThan(0)
    expect(parsed.deploy.restart).toBe(true)
  })

  it('refuses an empty step list, a missing command, and a too-short timeout', () => {
    expect(serverSchema({ id: 'web', command: 'node', deploy: { steps: [] } }) instanceof type.errors).toBe(true)
    expect(serverSchema({ id: 'web', command: 'node', deploy: { steps: [{ args: ['x'] }] } }) instanceof type.errors).toBe(true)
    expect(serverSchema({ id: 'web', command: 'node', deploy: { steps: [{ command: 'make', timeoutMs: 10 }] } }) instanceof type.errors).toBe(true)
  })

  it('is optional, and absent by default', () => {
    const parsed = serverSchema({ id: 'web', command: 'node' }) as { deploy?: unknown }
    expect(parsed.deploy).toBeUndefined()
  })

  it('carries no defaults in the patch — a patch sends what it means to keep', () => {
    const patch = serverPatchSchema({ deploy: { steps: [{ command: 'make' }] } }) as { deploy: { steps: Array<Record<string, unknown>> } }
    expect(patch.deploy.steps[0]).toEqual({ command: 'make' })
    expect(patch.deploy).not.toHaveProperty('restart')
  })

  it('is nulled by the patch, like every other group', () => {
    expect(serverPatchSchema({ deploy: null }) instanceof type.errors).toBe(false)
  })

  it('takes the secrets its steps may read, and stays absent for an entry that names none', () => {
    const parse = (deploy: Record<string, unknown>) => serverSchema({ id: 'web', command: 'node', secretEnv: ['TOKEN'], deploy: { steps: [{ command: 'make' }], ...deploy } })
    expect(parse({ secretEnv: ['TOKEN'] })).toMatchObject({ deploy: { secretEnv: ['TOKEN'] } })
    expect((parse({}) as { deploy: object }).deploy).not.toHaveProperty('secretEnv')
    expect(parse({ secretEnv: ['not a name'] }) instanceof type.errors).toBe(true)
  })

  it('warns about an undeclared name in a hand-edited file, which must still load', () => {
    const parsed = parseServersFile({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, servers: [{ id: 'web', command: 'node', secretEnv: ['TOKEN'], deploy: { steps: [{ command: 'make' }], secretEnv: ['TOKEN', 'TYPO'] } }] }, {})
    expect(parsed.errors).toEqual([])
    expect(parsed.warnings).toEqual([expect.stringMatching(/"web".*deploy\.secretEnv names "TYPO"/)])
  })
})
