import type { ServerConfig } from '#src/shared/contracts'
import type { ServerEditForm } from '#src/shared/server-form'
import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import { serverPatchSchema, serverSchema } from '#src/shared/contracts'
import { isAsleep, liveConfigUpdate, serverEditForm, serverEditPatch, serverEditPayload, unclosedStepQuote } from '#src/shared/server-form'

function config(overrides: Record<string, unknown> = {}): ServerConfig {
  const parsed = serverSchema({ id: 'web', command: 'node', port: 4000, ...overrides })
  if (parsed instanceof type.errors)
    throw new Error(parsed.summary)
  return { ...parsed, port: parsed.port ?? null } as ServerConfig
}

describe('the shared server edit form', () => {
  it('round-trips an untouched entry to an empty patch', () => {
    const filled = config({
      label: 'Web',
      health: { http: { expectStatus: 204 } },
      bootstrap: { command: 'install.sh', timeoutMs: 1500 },
      dump: { command: 'mongodump', waitMs: 9000 },
    })
    expect(serverEditPatch(serverEditForm(filled), filled)).toEqual({})
  })

  it('leaves deploy steps alone unless their box changed, whatever their arguments hold', () => {
    const filled = config({ secretEnv: ['TOKEN'], deploy: { steps: [{ command: 'sh', args: ['-c', 'git pull && make', 'two\nlines'], timeoutMs: 9000 }] } })
    const form = serverEditForm(filled)
    form.label = 'Web'
    expect(serverEditPatch(form, filled)).toEqual({ label: 'Web' })

    form.deploySecretEnv = 'TOKEN'
    expect(serverEditPatch(form, filled).deploy).toEqual({ ...filled.deploy, secretEnv: ['TOKEN'] })
    form.deploySteps = 'sh -c "make all"'
    expect(serverEditPatch(form, filled).deploy).toMatchObject({ steps: [{ command: 'sh', args: ['-c', 'make all'], timeoutMs: 9000 }] })
  })

  it('keeps undo steps through a save, and clears them with an emptied box', () => {
    const filled = config({ deploy: { steps: [{ command: 'git', args: ['pull'] }], undo: [{ command: 'git', args: ['reset', '--hard', '{previousCommit}'], timeoutMs: 9000 }] } })
    const form = serverEditForm(filled)
    form.deploySteps = 'git fetch'
    expect(serverEditPatch(form, filled).deploy).toMatchObject({ undo: filled.deploy!.undo })
    form.deployUndo = ''
    expect(serverEditPatch(form, filled).deploy).toMatchObject({ undo: [] })
    form.deployUndo = 'git "reset'
    expect(unclosedStepQuote(form)).toBe('"')
  })

  it('changes only the edited deploy step, and refuses a quote that is never closed', () => {
    const steps = [{ command: 'sh', args: ['-c', 'set -e\npnpm build'] }, { command: 'git', args: ['pull'], timeoutMs: 9000 }]
    const filled = config({ deploy: { steps } })
    const form = serverEditForm(filled)
    form.deploySteps = form.deploySteps.replace('pull', 'fetch')
    expect(serverEditPatch(form, filled).deploy).toMatchObject({ steps: [steps[0], { ...steps[1], args: ['fetch'] }] })

    form.deploySteps = 'sh -c "pnpm i && pnpm build'
    expect(unclosedStepQuote(form)).toBe('"')
    expect(serverPatchSchema(serverEditPayload(form, filled)), 'nothing guessed is ever sent').toBeInstanceOf(type.errors)
  })

  it('treats a cleared box as "nothing decided", never as 0', () => {
    const filled = config({ stop: { graceMs: 8000 }, restart: { maxRetries: 4 } })
    const form: ServerEditForm = serverEditForm(filled)
    form.stop.graceMs = ''
    form.restart.maxRetries = ''
    form.health.http.expectStatusBelow = ''
    form.logBufferLines = ''
    form.health.intervalMs = Number.NaN

    expect(serverEditPatch(form, filled)).toEqual({})
    const payload = serverEditPayload(form, filled)
    expect((payload.stop as { graceMs: number }).graceMs).toBe(8000)
    expect((payload.restart as { maxRetries: number }).maxRetries).toBe(4)
  })

  it('reads string boxes and keeps blanks that mean something', () => {
    const filled = config({ health: { http: { expectStatus: 204 } }, resources: { maxRssBytes: 512 * 1024 * 1024 } })
    const form: ServerEditForm = serverEditForm(filled)
    form.stop.graceMs = '250'
    form.port = ''
    form.maxRssMb = ''
    form.health.http.expectStatus = ''

    expect(serverEditPatch(form, filled)).toEqual({
      stop: { graceMs: 250 },
      port: null,
      resources: { maxRssBytes: 0 },
      health: { http: { ...filled.health.http, expectStatus: null } },
    })
  })

  it('edits the hook timeouts in seconds, keeping the group whole', () => {
    const filled = config({ load: { command: 'mongorestore', timeoutMs: 600_000, waitMs: 9000 } })
    const form: ServerEditForm = serverEditForm(filled)
    expect(form.load.timeoutSeconds).toBe(600)
    expect(form.bootstrap.timeoutSeconds).toBe(120)

    form.load.timeoutSeconds = '30'
    form.dump = { enabled: true, command: 'mongodump', args: '--archive\n{dumpDir}/db', env: '', timeoutSeconds: '' }
    const patch = serverEditPatch(form, filled)

    expect(patch.load).toEqual({ command: 'mongorestore', args: [], env: {}, timeoutMs: 30_000, waitMs: 9000 })
    // A cleared box on a new hook is the default, not 0 (which the schema refuses).
    expect(patch.dump).toEqual({ command: 'mongodump', args: ['--archive', '{dumpDir}/db'], env: {}, timeoutMs: 600_000 })
    expect(serverPatchSchema(serverEditPayload(form, filled)) instanceof type.errors).toBe(false)
  })

  it('diffs against the filled snapshot, so a change made elsewhere is not reverted', () => {
    const filled = config({ label: 'old' })
    const form: ServerEditForm = serverEditForm(filled)
    form.command = 'bun'

    // Another client renamed the entry after this form was filled.
    expect(serverEditPatch(form, filled)).toEqual({ command: 'bun' })
  })
})

describe('liveConfigUpdate', () => {
  const filled = config()

  it('ignores a frame that only re-created the same config', () => {
    expect(liveConfigUpdate(config(), filled, true)).toBe('keep')
  })

  it('refills a clean form, and keeps a dirty one with a notice', () => {
    const moved = config({ label: 'renamed' })
    expect(liveConfigUpdate(moved, filled, false)).toBe('refill')
    expect(liveConfigUpdate(moved, filled, true)).toBe('notice')
  })
})

describe('starting on the first visit', () => {
  it('leaves an untouched entry alone, with or without it', () => {
    for (const filled of [config(), config({ onDemand: { idleMinutes: 0 } }), config({ onDemand: null })])
      expect(serverEditPatch(serverEditForm(filled), filled)).toEqual({})
  })

  it('switches on with the default minutes, and off with `null`', () => {
    const off = config()
    const form: ServerEditForm = serverEditForm(off)
    form.onDemand.enabled = true
    expect(serverEditPatch(form, off)).toEqual({ onDemand: { idleMinutes: 15 } })

    const on = config({ onDemand: { idleMinutes: 30 } })
    const cleared: ServerEditForm = serverEditForm(on)
    cleared.onDemand.enabled = false
    expect(serverEditPatch(cleared, on)).toEqual({ onDemand: null })
  })

  it('keeps the filled minutes for a cleared box, and sends a typed 0', () => {
    const filled = config({ onDemand: { idleMinutes: 30 } })
    const form: ServerEditForm = serverEditForm(filled)
    form.onDemand.idleMinutes = ''
    expect(serverEditPatch(form, filled)).toEqual({})
    form.onDemand.idleMinutes = '0'
    expect(serverEditPatch(form, filled)).toEqual({ onDemand: { idleMinutes: 0 } })
  })

  it('reads asleep only for a stopped entry a visit can start', () => {
    const entry = (status: 'stopped' | 'running', overrides: Record<string, unknown> = {}) => ({ status, config: config({ onDemand: {}, ...overrides }) })
    expect(isAsleep(entry('stopped'))).toBe(true)
    expect(isAsleep(entry('running'))).toBe(false)
    expect(isAsleep(entry('stopped', { enabled: false }))).toBe(false)
    expect(isAsleep(entry('stopped', { port: null }))).toBe(false)
    expect(isAsleep(entry('stopped', { onDemand: null }))).toBe(false)
  })
})
