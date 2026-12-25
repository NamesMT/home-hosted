import { describe, expect, it } from 'vitest'
import { createWorkspaceForm, destinationBaseline, destinationConflicts, destinationsPatch, filledDestinations, workspaceBlockSnapshot } from '../src/components/settings/settingsForm'

function destinationRow(id: string) {
  return {
    kind: 'webhook' as const,
    id,
    enabled: true,
    useOwnSettings: false,
    chatId: null,
    tokenSet: false,
    url: `http://127.0.0.1:9/${id}`,
    method: 'POST' as const,
    format: 'json' as const,
    headers: '',
    onCrash: true,
    onUnhealthy: true,
    onForcedRestart: true,
    onRecovered: false,
    onHost: true,
    onDdns: true,
    cooldownMs: 120_000,
    lastResult: null,
    lastResultAt: null,
  }
}

describe('a destination with its own policy', () => {
  it.each(['onBackup', 'onCertificate', 'onAccess'] as const)('sends %s only when off, so an older panel accepts the save', (toggle) => {
    const own = { ...destinationRow('hook'), useOwnSettings: true, [toggle]: undefined } as never
    const form = createWorkspaceForm()
    form.destinations = [destinationBaseline(own)]
    const filled = [destinationBaseline(own)]
    form.destinations[0]!.headers = 'X: 1'
    expect(destinationsPatch([own], form.destinations, filled)?.destinations).toEqual([expect.not.objectContaining({ [toggle]: expect.anything() })])

    form.destinations[0]!.policy[toggle] = false
    expect(destinationsPatch([own], form.destinations, filled)?.destinations).toEqual([expect.objectContaining({ [toggle]: false })])
  })
})

describe('a replaced destination list survives a concurrent save', () => {
  it('sends no list when the form only edited the policy columns', () => {
    const form = createWorkspaceForm()
    form.destinations = [{
      id: 'alpha',
      kind: 'webhook',
      enabled: true,
      useOwnSettings: false,
      chatId: '',
      tokenSet: false,
      url: 'http://127.0.0.1:9/alpha',
      method: 'POST',
      format: 'json',
      headers: '',
      policy: { onCrash: true, onUnhealthy: true, onForcedRestart: true, onRecovered: false, onHost: true, onDdns: true, onBackup: true, onCertificate: true, onAccess: true, cooldownMs: 120_000 },
    }]
    const filled = filledDestinations(workspaceBlockSnapshot(form, 'notifications'))
    expect(filled?.map(entry => entry.id)).toEqual(['alpha'])

    const live = [destinationRow('alpha'), destinationRow('beta')]
    expect(destinationsPatch(live, form.destinations, filled)).toBeNull()
  })

  it('keeps a destination another client added, alongside this form\'s own new one', () => {
    const form = createWorkspaceForm()
    const base = {
      id: 'alpha',
      kind: 'webhook' as const,
      enabled: true,
      useOwnSettings: false,
      chatId: '',
      tokenSet: false,
      url: 'http://127.0.0.1:9/alpha',
      method: 'POST' as const,
      format: 'json' as const,
      headers: '',
      policy: { onCrash: true, onUnhealthy: true, onForcedRestart: true, onRecovered: false, onHost: true, onDdns: true, onBackup: true, onCertificate: true, onAccess: true, cooldownMs: 120_000 },
    }
    form.destinations = [base]
    const filled = filledDestinations(workspaceBlockSnapshot(form, 'notifications'))
    form.destinations = [...form.destinations, { ...base, id: 'gamma', url: 'http://127.0.0.1:9/gamma' }]

    const patch = destinationsPatch([destinationRow('alpha'), destinationRow('beta')], form.destinations, filled)
    expect(patch).not.toBeNull()
    expect((patch!.destinations as Array<{ id: string }>).map(entry => entry.id)).toEqual(['alpha', 'gamma', 'beta'])
  })

  it('still removes one this form actually deleted', () => {
    const form = createWorkspaceForm()
    const base = {
      id: 'alpha',
      kind: 'webhook' as const,
      enabled: true,
      useOwnSettings: false,
      chatId: '',
      tokenSet: false,
      url: 'http://127.0.0.1:9/alpha',
      method: 'POST' as const,
      format: 'json' as const,
      headers: '',
      policy: { onCrash: true, onUnhealthy: true, onForcedRestart: true, onRecovered: false, onHost: true, onDdns: true, onBackup: true, onCertificate: true, onAccess: true, cooldownMs: 120_000 },
    }
    form.destinations = [base, { ...base, id: 'beta', url: 'http://127.0.0.1:9/beta' }]
    const filled = filledDestinations(workspaceBlockSnapshot(form, 'notifications'))
    form.destinations = [base]

    const patch = destinationsPatch([destinationRow('alpha'), destinationRow('beta')], form.destinations, filled)
    expect(patch).toEqual({ destinations: [expect.objectContaining({ id: 'alpha' })] })
  })

  it('refuses to send a list the block was never filled with', () => {
    // A never-filled block holds `[]`, and `[]` on a replaced list means "delete every destination".
    expect(filledDestinations(undefined)).toBeUndefined()
    expect(destinationsPatch([destinationRow('alpha')], [], undefined)).toBeNull()
  })
})

describe('a same-destination clash is refused, not silently resolved', () => {
  const base = {
    id: 'alpha',
    kind: 'webhook' as const,
    enabled: true,
    useOwnSettings: false,
    chatId: '',
    tokenSet: false,
    url: 'http://127.0.0.1:9/alpha',
    method: 'POST' as const,
    format: 'json' as const,
    headers: '',
    policy: { onCrash: true, onUnhealthy: true, onForcedRestart: true, onRecovered: false, onHost: true, onDdns: true, onBackup: true, onCertificate: true, onAccess: true, cooldownMs: 120_000 },
  }

  it('names the destination both this form and another client changed', () => {
    const form = createWorkspaceForm()
    form.destinations = [base]
    const filled = filledDestinations(workspaceBlockSnapshot(form, 'notifications'))
    form.destinations = [{ ...base, url: 'http://127.0.0.1:9/MINE' }]
    const live = [{ ...destinationRow('alpha'), url: 'http://127.0.0.1:9/THEIRS' }]

    expect(destinationConflicts(live, form.destinations, filled)).toEqual(['alpha'])
  })

  it('says nothing when this form is the only one that touched it', () => {
    const form = createWorkspaceForm()
    form.destinations = [base]
    const filled = filledDestinations(workspaceBlockSnapshot(form, 'notifications'))
    form.destinations = [{ ...base, url: 'http://127.0.0.1:9/MINE' }]
    expect(destinationConflicts([destinationRow('alpha')], form.destinations, filled)).toEqual([])
  })

  it('says nothing when only the other client touched it, so a stale form still saves', () => {
    // Their save landed before this edit, so merging is right; refusing would block every stale page.
    const form = createWorkspaceForm()
    form.destinations = [base]
    const filled = filledDestinations(workspaceBlockSnapshot(form, 'notifications'))
    const live = [{ ...destinationRow('alpha'), url: 'http://127.0.0.1:9/THEIRS' }]
    expect(destinationConflicts(live, form.destinations, filled)).toEqual([])
  })
})
