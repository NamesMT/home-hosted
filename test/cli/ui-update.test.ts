import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { impliedAsset, planUiUpdate, usableCandidates } from '#src/cli/ui-update'
import { logger } from '#src/helpers/logger'
import { appVersion } from '#src/helpers/version'
import { UiService } from '#src/services/ui'
import { autoUpdateOfficialUi, officialTagFor, syncOfficialUi } from '#src/services/ui-update'

const official = { name: 'noc-console', version: '1.0.0', repo: 'NamesMT/home-hosted', tag: 'v0.6.0', asset: 'home-hosted-ui-noc-console.zip', unix: 1790366625 }
const foreign = { name: 'my-ui', version: '2.3.0', repo: 'someone/their-ui', tag: 'v2.3.0', asset: 'my-ui.zip', unix: null }

describe('planUiUpdate', () => {
  it('does nothing at all for the stock UI, which ships with the panel', () => {
    expect(planUiUpdate(null, 'v0.7.0')).toEqual({ kind: 'stock' })
  })

  it('pairs our own UI with this panel\'s release, whoever built the panel', () => {
    const plan = planUiUpdate(official, 'v0.7.0')
    expect(plan.kind).toBe('official')
    expect(plan).toMatchObject({ target: 'v0.7.0' })
  })

  it('has nothing to offer when the UI never said where it came from', () => {
    const plan = planUiUpdate({ ...official, repo: null }, 'v0.7.0')
    expect(plan.kind).toBe('unidentifiable')
  })

  it('offers the releases of someone else\'s UI instead of deciding', () => {
    const releases = [
      { tag: 'v2.4.0', assets: [{ name: 'my-ui.zip' }] },
      { tag: 'v2.3.0', assets: [{ name: 'my-ui.zip' }] },
      { tag: 'v2.5.0', assets: [{ name: 'other-ui.zip' }] },
    ]
    const plan = planUiUpdate(foreign, 'v0.7.0', releases)
    expect(plan.kind).toBe('choice')
    expect(plan).toMatchObject({ asset: 'my-ui.zip', candidates: [{ tag: 'v2.4.0', asset: 'my-ui.zip' }] })
  })

  it('is unidentifiable when not even the name is known', () => {
    const plan = planUiUpdate({ ...foreign, name: '', asset: null }, 'v0.7.0')
    expect(plan.kind).toBe('unidentifiable')
  })
})

describe('usableCandidates', () => {
  const releases = [
    { tag: 'v3.0.0', assets: [{ name: 'ui.zip' }, { name: 'notes.txt' }] },
    { tag: 'v2.0.0', assets: [{ name: 'ui.zip' }] },
    { tag: 'v1.0.0', assets: [{ name: 'ui.zip' }] },
    { tag: 'v0.9.0', assets: [{ name: 'other.zip' }] },
  ]

  it('lists only releases carrying the asset in use, newer than the installed tag', () => {
    expect(usableCandidates(releases, 'ui.zip', 'newer', 'v2.0.0')).toEqual([{ tag: 'v3.0.0', asset: 'ui.zip' }])
  })

  it('lists older releases under --old, and never the installed one', () => {
    expect(usableCandidates(releases, 'ui.zip', 'older', 'v2.0.0')).toEqual([{ tag: 'v1.0.0', asset: 'ui.zip' }])
  })

  it('skips a release that does not carry the asset at all', () => {
    const found = usableCandidates(releases, 'ui.zip', 'newer', null)
    expect(found.map(entry => entry.tag)).toEqual(['v3.0.0', 'v2.0.0', 'v1.0.0'])
  })

  it('matches the asset by unambiguous substring, as ui-switch does', () => {
    expect(usableCandidates([{ tag: 'v9.0.0', assets: [{ name: 'home-hosted-ui-thing.zip' }] }], 'thing', 'newer', null))
      .toEqual([{ tag: 'v9.0.0', asset: 'home-hosted-ui-thing.zip' }])
  })

  it('offers nothing when the installed tag is the newest release', () => {
    expect(usableCandidates(releases, 'ui.zip', 'newer', 'v3.0.0')).toEqual([])
  })
})

describe('impliedAsset', () => {
  it('uses the declared asset when there is one', () => {
    expect(impliedAsset(foreign)).toBe('my-ui.zip')
  })

  it('falls back to the UI name when the archive declared no asset', () => {
    expect(impliedAsset({ ...foreign, asset: null })).toBe('my-ui.zip')
  })

  it('has nothing to imply without either', () => {
    expect(impliedAsset({ ...foreign, name: '', asset: '' })).toBeNull()
  })
})

describe('officialTagFor', () => {
  it('pairs our own repo with this panel version', () => {
    expect(officialTagFor(official, '1.2.3')).toEqual({ tag: 'v1.2.3', repo: 'NamesMT/home-hosted' })
  })

  it('leaves another repo, and a missing or malformed repo, alone', () => {
    expect(officialTagFor(foreign, '1.2.3')).toBeNull()
    expect(officialTagFor({ tag: 'v1.0.0' }, '1.2.3')).toBeNull()
    expect(officialTagFor({ repo: 'not a slug' }, '1.2.3')).toBeNull()
    expect(officialTagFor(null, '1.2.3')).toBeNull()
  })
})

const dirs: string[] = []
const downloadDirs: string[] = []
const realMkdtemp = fs.promises.mkdtemp

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

async function uiZip(name = 'official-ui.zip'): Promise<string> {
  const writer = new ZipWriter(new Uint8ArrayWriter())
  await writer.add('index.html', new Uint8ArrayReader(Buffer.from('<!doctype html><title>official</title>')))
  const file = path.join(tempDir('hh-uizip-'), name)
  fs.writeFileSync(file, await writer.close())
  return file
}

function homeWith(meta?: Record<string, unknown> | 'unreadable'): string {
  const root = tempDir('hh-ui-home-')
  fs.mkdirSync(path.join(root, '.ui'), { recursive: true })
  fs.writeFileSync(path.join(root, '.ui', 'index.html'), '<!doctype html><title>old</title>')
  if (meta !== undefined)
    fs.writeFileSync(path.join(root, '.ui', 'ui.json'), meta === 'unreadable' ? '{' : JSON.stringify(meta))
  return root
}

const uiAt = (root: string): UiService => new UiService({ dataRoot: root })
function installedMeta(root: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(root, '.ui', 'ui.json'), 'utf8')) as Record<string, unknown>
}

async function stubRelease(
  tag: string,
  assets: Array<{ name: string, url: string }>,
  options: { status?: number, archive?: 'zip' | 'garbage', bytes?: string } = {},
): Promise<Array<{ url: string, init: RequestInit | undefined }>> {
  const archive = options.bytes !== undefined
    ? fs.readFileSync(options.bytes)
    : options.archive === 'garbage'
      ? Buffer.from('this is not a zip')
      : fs.readFileSync(await uiZip(assets[0]?.name ?? 'official-ui.zip'))
  const calls: Array<{ url: string, init: RequestInit | undefined }> = []
  vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    if (url.includes('/releases/'))
      return new Response(JSON.stringify({ tag_name: tag, assets }), { status: options.status ?? 200, headers: { 'content-type': 'application/json' } })
    return new Response(archive, { status: 200 })
  })
  return calls
}

const OWN_REPO = 'NamesMT/home-hosted'

function requestHeaders(init: RequestInit | undefined): Record<string, string> {
  return (init?.headers ?? {}) as Record<string, string>
}

beforeEach(() => {
  const recordingMkdtemp = async (prefix: string, options?: BufferEncoding): Promise<string> => {
    const dir = await realMkdtemp(prefix, options)
    dirs.push(dir)
    if (typeof prefix === 'string' && prefix.startsWith('hh-ui-'))
      downloadDirs.push(dir)
    return dir
  }
  fs.promises.mkdtemp = recordingMkdtemp as typeof fs.promises.mkdtemp
})

afterEach(async () => {
  fs.promises.mkdtemp = realMkdtemp
  vi.unstubAllGlobals()
  downloadDirs.length = 0
  for (const dir of dirs.splice(0))
    await fs.promises.rm(dir, { recursive: true, force: true })
})

describe('syncOfficialUi', () => {
  it('keeps a UI someone installed while the update was downloading', async () => {
    const root = homeWith(official)
    const ui = uiAt(root)
    const asset = { name: 'home-hosted-ui-noc-console.zip', url: 'https://api.github.com/asset/1' }
    const archive = fs.readFileSync(await uiZip(asset.name))
    vi.stubGlobal('fetch', async (input: unknown) => {
      const url = String(input)
      if (url.includes('/releases/'))
        return new Response(JSON.stringify({ tag_name: 'v1.2.3', assets: [asset] }), { status: 200, headers: { 'content-type': 'application/json' } })
      fs.writeFileSync(path.join(root, '.ui', 'ui.json'), JSON.stringify({ ...foreign, uploadedAt: 1 }))
      return new Response(archive, { status: 200 })
    })

    const result = await syncOfficialUi(ui, '1.2.3')

    expect(result.kind).toBe('failed')
    expect(installedMeta(root).name).toBe('my-ui')
    expect(fs.readFileSync(path.join(root, '.ui', 'index.html'), 'utf8')).toContain('old')
  })

  it('refuses an asset whose bytes do not match the release digest', async () => {
    const root = homeWith(official)
    await stubRelease('v1.2.3', [{ name: 'home-hosted-ui-noc-console.zip', url: 'https://api.github.com/asset/1', digest: `sha256:${'0'.repeat(64)}` } as { name: string, url: string }])

    const result = await syncOfficialUi(uiAt(root), '1.2.3')

    expect(result.kind).toBe('failed')
    expect(result.kind === 'failed' && result.error).toContain('sha256')
    expect(installedMeta(root).tag).toBe('v0.6.0')
  })

  it('installs an asset whose bytes match the release digest', async () => {
    const root = homeWith(official)
    // The same bytes must be hashed and served: zip.js stamps the current time, so two `uiZip` calls can differ.
    const file = await uiZip('home-hosted-ui-noc-console.zip')
    const digest = `sha256:${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`
    await stubRelease('v1.2.3', [{ name: 'home-hosted-ui-noc-console.zip', url: 'https://api.github.com/asset/1', digest } as { name: string, url: string }], { bytes: file })

    await expect(syncOfficialUi(uiAt(root), '1.2.3')).resolves.toEqual({ kind: 'updated', tag: 'v1.2.3' })
  })

  it('leaves the stock UI alone without looking anything up', async () => {
    const root = tempDir('hh-ui-home-')
    const calls = await stubRelease('v9.9.9', [])

    await expect(syncOfficialUi(uiAt(root), '1.2.3')).resolves.toEqual({ kind: 'not-custom' })
    expect(calls).toEqual([])
  })

  it('has no identity to work from without a readable ui.json', async () => {
    const calls = await stubRelease('v9.9.9', [])

    await expect(syncOfficialUi(uiAt(homeWith()), '1.2.3')).resolves.toEqual({ kind: 'no-identity' })
    await expect(syncOfficialUi(uiAt(homeWith('unreadable')), '1.2.3')).resolves.toEqual({ kind: 'no-identity' })
    await expect(syncOfficialUi(uiAt(homeWith({ name: 'mine' })), '1.2.3')).resolves.toEqual({ kind: 'no-identity' })
    await expect(syncOfficialUi(uiAt(homeWith({ repo: 'not a slug' })), '1.2.3')).resolves.toEqual({ kind: 'no-identity' })
    expect(calls).toEqual([])
  })

  it('never guesses at someone else\'s UI, however new its release looks', async () => {
    const root = homeWith({ name: 'my-ui', repo: 'someone/their-ui', tag: 'v1.0.0' })
    const calls = await stubRelease('v9.9.9', [])

    await expect(syncOfficialUi(uiAt(root), '1.2.3')).resolves.toEqual({ kind: 'foreign' })
    expect(calls).toEqual([])
    expect(installedMeta(root).tag).toBe('v1.0.0')
  })

  it('does nothing when the UI already came from this panel\'s release', async () => {
    const root = homeWith({ name: 'noc-console', repo: OWN_REPO, tag: `v${appVersion()}`, asset: 'ui.zip' })
    const calls = await stubRelease('v9.9.9', [])

    await expect(syncOfficialUi(uiAt(root))).resolves.toEqual({ kind: 'current', tag: `v${appVersion()}` })
    expect(calls).toEqual([])
  })

  it('installs this panel\'s release, by its own tag, over the old UI', async () => {
    const root = homeWith({ name: 'noc-console', version: '1.0.0', repo: OWN_REPO, tag: 'v1.0.0', asset: 'home-hosted-ui-noc-console.zip' })
    const calls = await stubRelease('v1.2.3', [{ name: 'home-hosted-ui-noc-console.zip', url: 'https://api.github.com/asset/1' }])

    await expect(syncOfficialUi(uiAt(root), '1.2.3')).resolves.toEqual({ kind: 'updated', tag: 'v1.2.3' })

    expect(calls[0]!.url).toBe(`https://api.github.com/repos/${OWN_REPO}/releases/tags/v1.2.3`)
    expect(calls[1]!.url).toBe('https://api.github.com/asset/1')
    expect(requestHeaders(calls[1]!.init).accept).toBe('application/octet-stream')
    expect(requestHeaders(calls[1]!.init)['user-agent']).toBe('home-hosted/1.2.3')

    expect(installedMeta(root).tag).toBe('v1.2.3')
    expect(fs.readFileSync(path.join(root, '.ui', 'index.html'), 'utf8')).toContain('official')
    expect(downloadDirs.filter(dir => fs.existsSync(dir))).toEqual([])
  })

  it('takes the only UI asset when the archive never named one', async () => {
    const root = homeWith({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0' })
    const calls = await stubRelease('v1.2.3', [
      { name: undefined as unknown as string, url: 'https://api.github.com/asset/nameless' },
      { name: 'SHA256SUMS', url: 'https://api.github.com/asset/sums' },
      { name: 'home-hosted-ui-noc-console.zip', url: 'https://api.github.com/asset/1' },
    ])

    await expect(syncOfficialUi(uiAt(root), '1.2.3')).resolves.toEqual({ kind: 'updated', tag: 'v1.2.3' })
    expect(calls[1]!.url).toBe('https://api.github.com/asset/1')
  })

  it('sends the token from the environment, so an unattended call is not rate-limited', async () => {
    const root = homeWith({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'ui.zip' })
    const calls = await stubRelease('v1.2.3', [{ name: 'ui.zip', url: 'https://api.github.com/asset/1' }])

    delete process.env.GITHUB_TOKEN
    process.env.GH_TOKEN = 'gh-fallback'
    try {
      await syncOfficialUi(uiAt(root), '1.2.3')
      expect(requestHeaders(calls[0]!.init).authorization).toBe('Bearer gh-fallback')
    }
    finally {
      delete process.env.GH_TOKEN
    }
  })

  it('still reports a failure that is not an Error at all', async () => {
    homeWith({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'ui.zip' })
    await stubRelease('v1.2.3', [{ name: 'ui.zip', url: 'https://api.github.com/asset/1' }])

    const boom: unknown = 'the disk went away'
    const throwing = {
      custom: true,
      readMeta: () => ({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'ui.zip' }),
      install: async () => { throw boom },
    } as unknown as UiService

    await expect(syncOfficialUi(throwing, '1.2.3')).resolves.toEqual({ kind: 'failed', error: 'the disk went away' })
  })

  it('reports every failure as a value, and leaves the old UI serving', async () => {
    const noAsset = homeWith({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'ui.zip' })
    await stubRelease('v1.2.3', [{ name: 'SHA256SUMS', url: 'https://api.github.com/asset/sums' }])
    await expect(syncOfficialUi(uiAt(noAsset), '1.2.3'))
      .resolves
      .toEqual({ kind: 'failed', error: 'no UI asset in NamesMT/home-hosted@v1.2.3' })
    expect(installedMeta(noAsset).tag).toBe('v1.0.0')

    const wrongName = homeWith({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'ghost.zip' })
    await stubRelease('v1.2.3', [{ name: 'home-hosted-ui-stock.zip', url: 'https://api.github.com/asset/1' }])
    const unmatched = await syncOfficialUi(uiAt(wrongName), '1.2.3')
    expect(unmatched).toMatchObject({ kind: 'failed' })
    expect(unmatched.kind === 'failed' && unmatched.error).toContain('no asset matches "ghost.zip"')
    expect(installedMeta(wrongName).tag).toBe('v1.0.0')

    const badArchive = homeWith({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'ui.zip' })
    await stubRelease('v1.2.3', [{ name: 'ui.zip', url: 'https://api.github.com/asset/1' }], { archive: 'garbage' })
    await expect(syncOfficialUi(uiAt(badArchive), '1.2.3'))
      .resolves
      .toEqual({ kind: 'failed', error: 'the upload is not a zip archive' })
    expect(fs.readFileSync(path.join(badArchive, '.ui', 'index.html'), 'utf8')).toContain('old')
    expect(downloadDirs.filter(dir => fs.existsSync(dir))).toEqual([])

    const unreachable = homeWith({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'ui.zip' })
    vi.stubGlobal('fetch', async () => { throw new TypeError('fetch failed') })
    const offline = await syncOfficialUi(uiAt(unreachable), '1.2.3')
    expect(offline).toMatchObject({ kind: 'failed' })
    expect(offline.kind === 'failed' && offline.error).toContain('could not reach GitHub')

    const missingRelease = homeWith({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'ui.zip' })
    const calls = await stubRelease('v1.2.3', [{ name: 'ui.zip', url: 'https://api.github.com/asset/1' }], { status: 404 })
    const notFound = await syncOfficialUi(uiAt(missingRelease), '1.2.3')
    expect(notFound).toMatchObject({ kind: 'failed' })
    expect(notFound.kind === 'failed' && notFound.error).toContain('no release tagged "v1.2.3"')
    expect(calls).toHaveLength(1)
  })
})

describe('autoUpdateOfficialUi', () => {
  const lines: string[] = []
  let savedInfo: typeof logger.info
  let savedWarn: typeof logger.warn

  beforeEach(() => {
    lines.length = 0
    savedInfo = logger.info
    savedWarn = logger.warn
    logger.info = ((...args: unknown[]) => { lines.push(String(args[0])) }) as typeof logger.info
    logger.warn = ((...args: unknown[]) => { lines.push(String(args[0])) }) as typeof logger.warn
  })

  afterEach(() => {
    logger.info = savedInfo
    logger.warn = savedWarn
  })

  async function waitForLines(count: number): Promise<void> {
    for (let attempt = 0; attempt < 400 && lines.length < count; attempt++)
      await new Promise(resolve => setTimeout(resolve, 5))
    expect(lines.length, JSON.stringify(lines)).toBeGreaterThanOrEqual(count)
  }

  it('says nothing at all when there is no custom UI to pair', async () => {
    const calls = await stubRelease('v9.9.9', [])
    const root = tempDir('hh-ui-home-')

    autoUpdateOfficialUi(uiAt(root), '1.2.3')
    autoUpdateOfficialUi(uiAt(homeWith({ name: 'mine', repo: 'someone/their-ui', tag: 'v1.0.0' })), '1.2.3')
    autoUpdateOfficialUi(uiAt(homeWith({ name: 'mine', repo: OWN_REPO, tag: 'v1.2.3' })), '1.2.3')
    await new Promise(resolve => setTimeout(resolve, 30))

    expect(lines).toEqual([])
    expect(calls).toEqual([])
  })

  it('updates a stale official UI and logs both ends of it', async () => {
    const root = homeWith({ repo: OWN_REPO, tag: 'v1.0.0', asset: 'ui.zip' })
    await stubRelease('v1.2.3', [{ name: 'ui.zip', url: 'https://api.github.com/asset/1' }])

    autoUpdateOfficialUi(uiAt(root), '1.2.3')
    await waitForLines(2)

    expect(lines[0]).toContain('custom UI  came from v1.0.0; this panel is v1.2.3 — updating')
    expect(lines[1]).toBe('ui:      updated to v1.2.3 — refresh the browser')
    expect(installedMeta(root).tag).toBe('v1.2.3')
  })

  it('says an unknown release when the archive recorded no tag', async () => {
    const root = homeWith({ name: 'noc-console', repo: OWN_REPO, asset: 'ui.zip' })
    await stubRelease('v1.2.3', [{ name: 'ui.zip', url: 'https://api.github.com/asset/1' }])

    autoUpdateOfficialUi(uiAt(root), '1.2.3')
    await waitForLines(2)
    expect(lines[0]).toContain('came from an unknown release; this panel is v1.2.3 — updating')
    expect(installedMeta(root).tag).toBe('v1.2.3')
  })

  it('names the UI and its version when the archive declared them', async () => {
    const root = homeWith({ name: 'noc-console', version: '1.0.0', repo: OWN_REPO, tag: 'v1.0.0' })
    await stubRelease('v1.2.3', [{ name: 'ui.zip', url: 'https://api.github.com/asset/1' }])

    autoUpdateOfficialUi(uiAt(root), '1.2.3')
    // Both lines, so the background install has settled before the temp home is removed.
    await waitForLines(2)
    expect(lines[0]).toContain('noc-console 1.0.0 came from v1.0.0')
  })

  it('reports a UI it never got, and never throws at the caller', async () => {
    const root = homeWith({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'ui.zip' })
    await stubRelease('v1.2.3', [{ name: 'ui.zip', url: 'https://api.github.com/asset/1' }], { status: 404 })

    expect(() => autoUpdateOfficialUi(uiAt(root), '1.2.3')).not.toThrow()
    await waitForLines(2)
    expect(lines[1]).toContain('could not update to v1.2.3: no release tagged "v1.2.3"')
    expect(installedMeta(root).tag).toBe('v1.0.0')
  })
})

/** `uiUpdate()` resolves `$HHOSTED_HOME` at import, so each case sets its own temp home and re-imports. */
describe('uiUpdate', () => {
  const savedHome = process.env.HHOSTED_HOME

  afterEach(() => {
    if (savedHome === undefined)
      delete process.env.HHOSTED_HOME
    else
      process.env.HHOSTED_HOME = savedHome
    vi.resetModules()
  })

  const io = {
    write: () => {},
    prompt: async () => '',
    style: { bold: (text: string) => text, dim: (text: string) => text, green: (text: string) => text },
  }

  it('records the release it fetched, not the tag the archive shipped with', async () => {
    const root = tempDir('hh-ui-cli-')
    process.env.HHOSTED_HOME = root
    fs.mkdirSync(path.join(root, '.hh', '.ui'), { recursive: true })
    fs.writeFileSync(path.join(root, '.hh', '.ui', 'ui.json'), JSON.stringify({ name: 'noc-console', repo: OWN_REPO, tag: 'v0.6.0', asset: 'ui.zip' }))
    fs.writeFileSync(path.join(root, '.hh', '.ui', 'index.html'), '<!doctype html><title>old</title>')

    const zipPath = await uiZip('ui.zip')
    const archive = fs.readFileSync(zipPath)
    vi.stubGlobal('fetch', async (input: unknown) => {
      const url = String(input)
      if (url.includes('/releases/'))
        return new Response(JSON.stringify({ tag_name: 'v1.2.3', assets: [{ name: 'ui.zip', url: 'https://api.github.com/asset/1' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      return new Response(archive, { status: 200 })
    })

    vi.resetModules()
    const { uiUpdate } = await import('#src/cli/ui-update')
    await uiUpdate(['--tag', 'v1.2.3'], io)

    const installed = JSON.parse(fs.readFileSync(path.join(root, '.hh', '.ui', 'ui.json'), 'utf8')) as Record<string, unknown>
    expect(installed.tag).toBe('v1.2.3')
  })

  it('installs nothing under --check, even when --tag names a release', async () => {
    const root = tempDir('hh-ui-cli-')
    process.env.HHOSTED_HOME = root
    fs.mkdirSync(path.join(root, '.hh', '.ui'), { recursive: true })
    fs.writeFileSync(path.join(root, '.hh', '.ui', 'ui.json'), JSON.stringify({ name: 'noc-console', repo: OWN_REPO, tag: 'v0.6.0', asset: 'ui.zip' }))
    const before = fs.readFileSync(path.join(root, '.hh', '.ui', 'ui.json'), 'utf8')

    let downloaded = false
    vi.stubGlobal('fetch', async (input: unknown) => {
      if (!String(input).includes('/releases/'))
        downloaded = true
      return new Response(JSON.stringify({ tag_name: 'v1.2.3', assets: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
    })

    vi.resetModules()
    const { uiUpdate } = await import('#src/cli/ui-update')
    await uiUpdate(['--check', '--tag', 'v1.2.3'], io)

    expect(downloaded).toBe(false)
    expect(fs.readFileSync(path.join(root, '.hh', '.ui', 'ui.json'), 'utf8')).toBe(before)
  })

  it('names the asset once when no release carries it', async () => {
    const root = tempDir('hh-ui-cli-')
    process.env.HHOSTED_HOME = root
    fs.mkdirSync(path.join(root, '.hh', '.ui'), { recursive: true })
    vi.stubGlobal('fetch', async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }))
    let printed = ''
    for (const meta of [{ name: 'other', asset: 'my-ui.zip' }, { name: 'my-ui' }]) {
      fs.writeFileSync(path.join(root, '.hh', '.ui', 'ui.json'), JSON.stringify({ ...meta, repo: 'someone/their-ui', tag: 'v1.0.0' }))
      vi.resetModules()
      const { uiUpdate } = await import('#src/cli/ui-update')
      printed = ''
      await uiUpdate(['--check'], { ...io, write: (text: string) => { printed += text } })
      expect(printed).toContain('no release carries my-ui.zip\n')
    }
  })

  it('refuses to pick between releases when it cannot ask', async () => {
    const root = tempDir('hh-ui-cli-')
    process.env.HHOSTED_HOME = root
    fs.mkdirSync(path.join(root, '.hh', '.ui'), { recursive: true })
    fs.writeFileSync(path.join(root, '.hh', '.ui', 'ui.json'), JSON.stringify({ name: 'my-ui', repo: 'someone/their-ui', tag: 'v1.0.0', asset: 'my-ui.zip' }))

    const releases = [
      { tag_name: 'v3.0.0', assets: [{ name: 'my-ui.zip', url: 'https://api.github.com/asset/3' }] },
      { tag_name: 'v2.0.0', assets: [{ name: 'my-ui.zip', url: 'https://api.github.com/asset/2' }] },
    ]
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(releases), { status: 200, headers: { 'content-type': 'application/json' } }))

    vi.resetModules()
    const { uiUpdate } = await import('#src/cli/ui-update')
    // `prompt` is only wired up when stdin is a TTY; under vitest it is not.
    await expect(uiUpdate([], io)).rejects.toThrow(/run it in a terminal/)
  })
})

describe('ui-update --asset', () => {
  const savedHome = process.env.HHOSTED_HOME

  afterEach(() => {
    if (savedHome === undefined)
      delete process.env.HHOSTED_HOME
    else
      process.env.HHOSTED_HOME = savedHome
    vi.resetModules()
  })

  const io = {
    write: () => {},
    prompt: async () => '',
    style: { bold: (text: string) => text, dim: (text: string) => text, green: (text: string) => text },
  }

  function homeWithUi(meta: Record<string, unknown>): string {
    const root = tempDir('hh-ui-asset-')
    process.env.HHOSTED_HOME = root
    const ui = path.join(root, '.hh', '.ui')
    fs.mkdirSync(ui, { recursive: true })
    fs.writeFileSync(path.join(ui, 'ui.json'), JSON.stringify(meta))
    fs.writeFileSync(path.join(ui, 'index.html'), '<!doctype html><title>old</title>')
    return root
  }

  function cliInstalledMeta(root: string): Record<string, unknown> {
    return JSON.parse(fs.readFileSync(path.join(root, '.hh', '.ui', 'ui.json'), 'utf8')) as Record<string, unknown>
  }

  async function stubBothAssets(tag: string): Promise<Array<{ url: string }>> {
    const stock = fs.readFileSync(await uiZip('home-hosted-ui-stock.zip'))
    const calls: Array<{ url: string }> = []
    vi.stubGlobal('fetch', async (input: unknown) => {
      const url = String(input)
      calls.push({ url })
      if (url.includes('/releases/')) {
        return new Response(JSON.stringify({
          tag_name: tag,
          assets: [
            { name: 'home-hosted-ui-stock.zip', url: 'https://api.github.com/asset/stock' },
            { name: 'home-hosted-ui-noc-console.zip', url: 'https://api.github.com/asset/noc' },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(stock, { status: 200 })
    })
    return calls
  }

  it('installs the asset the flag names, not the one the UI declared', async () => {
    const root = homeWithUi({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'home-hosted-ui-noc-console.zip' })
    const calls = await stubBothAssets('v1.2.3')

    vi.resetModules()
    const { uiUpdate } = await import('#src/cli/ui-update')
    await uiUpdate(['--asset', 'stock'], io)

    expect(calls.map(call => call.url)).toContain('https://api.github.com/asset/stock')
    expect(calls.map(call => call.url)).not.toContain('https://api.github.com/asset/noc')
    expect(cliInstalledMeta(root).tag).toBe('v1.2.3')
  })

  it('offers the flagged asset when the UI is someone else\'s', async () => {
    homeWithUi({ name: 'my-ui', repo: 'someone/their-ui', tag: 'v1.0.0', asset: 'my-ui.zip' })
    const archive = fs.readFileSync(await uiZip('alt.zip'))
    const calls: Array<{ url: string }> = []
    vi.stubGlobal('fetch', async (input: unknown) => {
      const url = String(input)
      calls.push({ url })
      if (url.includes('?per_page='))
        return new Response(JSON.stringify([{ tag_name: 'v2.0.0', assets: [{ name: 'alt.zip', url: 'https://api.github.com/asset/alt' }] }]), { status: 200, headers: { 'content-type': 'application/json' } })
      if (url.includes('/releases/'))
        return new Response(JSON.stringify({ tag_name: 'v2.0.0', assets: [{ name: 'alt.zip', url: 'https://api.github.com/asset/alt' }] }), { status: 200, headers: { 'content-type': 'application/json' } })
      return new Response(archive, { status: 200 })
    })

    vi.resetModules()
    const { uiUpdate } = await import('#src/cli/ui-update')
    await uiUpdate(['--asset', 'alt.zip'], io)

    expect(calls.map(call => call.url)).toContain('https://api.github.com/asset/alt')
  })

  it('refuses an empty --asset instead of ignoring it', async () => {
    homeWithUi({ name: 'noc-console', repo: OWN_REPO, tag: 'v1.0.0', asset: 'home-hosted-ui-noc-console.zip' })
    await stubBothAssets('v1.2.3')

    vi.resetModules()
    const { uiUpdate } = await import('#src/cli/ui-update')
    await expect(uiUpdate(['--asset', ''], io)).rejects.toThrow(/--asset is empty/)
  })
})

describe('ui-update --asset with no repository', () => {
  const savedHome = process.env.HHOSTED_HOME

  afterEach(() => {
    if (savedHome === undefined)
      delete process.env.HHOSTED_HOME
    else
      process.env.HHOSTED_HOME = savedHome
    vi.resetModules()
  })

  it('refuses, and names the flag and the repo that would make it work', async () => {
    const root = tempDir('hh-ui-norepo-')
    process.env.HHOSTED_HOME = root
    const ui = path.join(root, '.hh', '.ui')
    fs.mkdirSync(ui, { recursive: true })
    fs.writeFileSync(path.join(ui, 'ui.json'), JSON.stringify({ name: 'mine' }))
    fs.writeFileSync(path.join(ui, 'index.html'), '<!doctype html><title>mine</title>')

    vi.resetModules()
    const { uiUpdate } = await import('#src/cli/ui-update')
    await expect(uiUpdate(['--asset', 'stock'], {
      write: () => {},
      prompt: async () => '',
      style: { bold: (text: string) => text, dim: (text: string) => text, green: (text: string) => text },
    })).rejects.toThrow(/--asset needs a repository.*--repo NamesMT\/home-hosted --asset stock/s)
  })
})
