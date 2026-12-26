import type { RouteDraft } from '#src/shared/proxy-form'
import { describe, expect, it } from 'vitest'
import { reactive, ref, toRaw } from 'vue'
import { accessFromForm, applyRouteDraft, cloneRoutes, dnsAccountOptions, newRouteDraft, newRouteKey, parseUpstream, routesPatch, routeTlsSource, routeUrl, toProxyRoutes, upstreamTarget, validateRouteDraft } from '#src/shared/proxy-form'

function route(overrides: Partial<RouteDraft> = {}): RouteDraft {
  return {
    key: newRouteKey(),
    id: 'gitea',
    host: 'git.example.com',
    enabled: true,
    target: 'external',
    workspace: '',
    server: '',
    url: 'http://10.0.0.5:3000',
    path: '',
    tls: 'off',
    dnsAccount: '',
    ...overrides,
  }
}

describe('cloneRoutes', () => {
  it('detaches every row, so an edit cannot reach live state', () => {
    const live = [route()]
    const [draft] = cloneRoutes(live)

    draft!.host = 'other.example.com'
    expect(live[0]!.host).toBe('git.example.com')
  })

  it('gives every cloned row its own key, which is why an edit matches by id', () => {
    const [first] = cloneRoutes([route()])
    const [second] = cloneRoutes([route()])

    expect(first!.id).toBe(second!.id)
    expect(first!.key).not.toBe(second!.key)
  })

  it('clones a route list a page rebuilt, which `structuredClone(toRaw(...))` cannot', () => {
    const routes = ref([route(), route({ id: 'media', host: 'media.example.com' })])
    routes.value = routes.value.filter(entry => entry.id !== 'gitea')
    expect(() => structuredClone(toRaw(routes.value)), 'anti-vacuity: the old clone throws').toThrow(/could not be cloned/)

    const drafts = cloneRoutes(routes.value)
    expect(drafts.map(entry => entry.host)).toEqual(['media.example.com'])
    expect(() => structuredClone(drafts)).not.toThrow()
  })

  it('accepts a plain list too, which is what a test and a fresh fill hand it', () => {
    const live = reactive([route()])
    expect(cloneRoutes(live).map(entry => entry.host)).toEqual(['git.example.com'])
  })
})

/** A row is matched by id, never `key`: a state frame re-clones the list and mints fresh keys. */
describe('applyRouteDraft', () => {
  it('edits the row it was opened from, even after the list is re-cloned', () => {
    const held = route({ key: 'row-1' })
    const recloned = [route({ key: 'fresh-1' }), route({ id: 'media', host: 'media.example.com', key: 'fresh-2' })]
    expect(recloned[0]!.key).not.toBe(held.key)

    const applied = applyRouteDraft(recloned, held, { ...held, host: 'git2.example.com' })

    expect(applied.map(entry => entry.host)).toEqual(['git2.example.com', 'media.example.com'])
    expect(applied[1]!.id).toBe('media')
  })

  it('appends when the dialog is adding, not editing', () => {
    const added = applyRouteDraft([route()], null, route({ id: 'media', host: 'media.example.com' }))
    expect(added.map(entry => entry.id)).toEqual(['gitea', 'media'])
  })

  it('leaves the list alone when the edited id is gone', () => {
    const applied = applyRouteDraft(
      [route({ id: 'media', host: 'media.example.com' })],
      route(),
      route({ host: 'new.example.com' }),
    )
    expect(applied.map(entry => entry.id)).toEqual(['media'])
  })
})

describe('one route form for the UI and the panel', () => {
  it('refuses a draft that shadows another route in another case or spelling', () => {
    const others = [route({ id: 'a', host: 'x.example.com', path: '/app' })]
    for (const [host, path] of [['X.Example.com', '/App'], ['x.example.com', '/app/']]) {
      const errors = validateRouteDraft(route({ id: 'b', host, path }), { others, workspaces: [] })
      expect(errors.host, `${host}${path}`).toBeTruthy()
    }
  })

  it('accepts the same upstreams the panel does, and refuses a path it would drop', () => {
    expect(parseUpstream('https://nas.local:9000/x')).toBeNull()
    expect(parseUpstream('http://user@10.0.0.5')).toBeNull()
    expect(parseUpstream('ftp://10.0.0.5')).toBeNull()
    expect(parseUpstream('http://10.0.0.5:99999')).toBeNull()
    expect(parseUpstream('https://nas.local:9000/')).toEqual({ host: 'nas.local', port: '9000' })
    expect(upstreamTarget('http://[::1]:8080')).toEqual({ host: '[::1]', port: 8080, dial: '[::1]:8080', tls: false })
    expect(upstreamTarget('HTTPS://NAS.lan')).toEqual({ host: 'nas.lan', port: 443, dial: 'nas.lan:443', tls: true })
  })

  it('refuses an upstream host longer than DNS allows, and keeps IPv6 working', () => {
    expect(upstreamTarget(`http://${'a'.repeat(300)}.com:8080`), 'a 304-character host was accepted').toBeNull()
    expect(upstreamTarget(`http://${'b'.repeat(70)}.example.com:80`), 'a 70-character label was accepted').toBeNull()
    expect(upstreamTarget(`http://${'c'.repeat(63)}.example.com:80`)).not.toBeNull()
    expect(upstreamTarget('http://[2001:db8::1]:80')?.dial).toBe('[2001:db8::1]:80')
    expect(upstreamTarget('http://10.0.0.5:8080')?.dial).toBe('10.0.0.5:8080')
  })

  it('links a path prefix in its canonical form', () => {
    expect(routeUrl({ host: 'a.lan', path: 'app/', tls: 'off' }, 80, 443)).toBe('http://a.lan/app')
  })
})

describe('the upstream verification opt-out', () => {
  it('is absent on a new route, so creating one verifies the upstream', () => {
    // Absent, not `false`: the wire form omits it, and an older panel has no such key.
    expect(newRouteDraft()).not.toHaveProperty('upstreamSkipVerify')
  })

  it('survives the clone a dialog fills its form from, and the wire a save sends', () => {
    const live = [{ ...route({ tls: 'auto', url: 'https://10.0.0.5:8443' }), upstreamSkipVerify: true }]
    const [draft] = cloneRoutes(live)
    expect(draft!.upstreamSkipVerify, 'a clone must keep the opt-out, or Save clears it').toBe(true)

    expect(toProxyRoutes([draft!])[0]).toMatchObject({ upstreamSkipVerify: true })
    expect(toProxyRoutes(cloneRoutes([route()]))[0]).not.toHaveProperty('upstreamSkipVerify')
  })
})

describe('routeTlsSource', () => {
  it('names who the certificate comes from', () => {
    expect(routeTlsSource({ tls: 'off', host: 'git.example.org' })).toBe('plain')
    expect(routeTlsSource({ tls: 'manual', host: 'git.example.org' })).toBe('uploaded')
    expect(routeTlsSource({ tls: 'auto', host: 'git.example.org' })).toBe('public')
    expect(routeTlsSource({ tls: 'auto', host: 'git.lan' })).toBe('local')
  })
})

describe('dnsAccountOptions', () => {
  const words = { automatic: 'AUTO', noTxt: 'NO-TXT', noCredentials: 'NO-CREDS', noZones: 'NO-ZONES' }
  const account = { workspace: 'default', account: 'cf', provider: 'cloudflare', label: '', writesTxt: true, hasCredentials: true, zones: ['a.org'] }

  it('marks an account that cannot answer with the first reason, in the caller\'s words', () => {
    const labels = dnsAccountOptions([
      account,
      { ...account, writesTxt: false, hasCredentials: false },
      { ...account, hasCredentials: false, zones: [] },
      { ...account, zones: [] },
    ], words).map(option => option.label)
    expect(labels).toEqual([
      'AUTO',
      'cf · cloudflare · default — a.org',
      'cf · cloudflare · default — a.org (NO-TXT)',
      'cf · cloudflare · default (NO-CREDS)',
      'cf · cloudflare · default (NO-ZONES)',
    ])
  })
})

describe('who may open a route', () => {
  it('turns the switch and the list into a rule, and nothing into none', () => {
    expect(accessFromForm(false, ' ')).toBeUndefined()
    expect(accessFromForm(true, '')).toEqual({ signIn: true })
    expect(accessFromForm(false, '192.168.1.0/24,\n10.0.0.5')).toEqual({ networks: ['192.168.1.0/24', '10.0.0.5'] })
  })

  it('hands back the stored rule when neither box changed, however it was spelled', () => {
    const stored = { signIn: false, networks: ['10.0.0.5'] }
    expect(accessFromForm(false, '10.0.0.5', stored)).toBe(stored)
    expect(accessFromForm(true, '10.0.0.5', stored)).toEqual({ signIn: true, networks: ['10.0.0.5'] })
  })

  it('refuses a network that is neither an address nor a range', () => {
    const errors = validateRouteDraft(route({ access: { networks: ['10.0.0.0/8', 'home'] } }), { others: [], workspaces: [] })
    expect(errors.networks).toContain('"home"')
    expect(errors.networks).not.toContain('10.0.0.0/8')
  })

  it('says `null` for a rule taken away, also when the edit renamed the row', () => {
    const stored = [route({ access: { signIn: true } })]
    for (const id of ['gitea', 'git-example-com']) {
      const sent = routesPatch(stored, [route({ id })], stored)
      expect(sent, id).toEqual([expect.objectContaining({ id, access: null })])
    }
  })

  it('leaves a rule another client added meanwhile to the panel', () => {
    const filled = [route(), route({ id: 'media', host: 'media.example.com' })]
    const live = [route({ access: { signIn: true } }), filled[1]!]
    const sent = routesPatch(live, [filled[0]!, route({ id: 'media', host: 'media.example.com', url: 'http://10.0.0.6' })], filled)
    expect(sent![0]).not.toHaveProperty('access')
  })
})

it('opens a route whose rule was cleared while its hostname changed', () => {
  const guarded = [route({ access: { signIn: true } })]
  expect(routesPatch(guarded, [route({ id: 'moved', host: 'moved.example.com' })], guarded)).toEqual([expect.objectContaining({ id: 'moved', access: null })])
})
