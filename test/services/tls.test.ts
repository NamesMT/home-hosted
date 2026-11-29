import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TlsStore, validatePair } from '#src/services/tls'
import { hasOpenssl, hasOpensslExplicitDates } from '../support/capabilities'

let dir = ''
let cert = ''
let key = ''
let otherKey = ''

/** Detected at module load: it.runIf is evaluated at collection, before any hook runs. */

beforeAll(async () => {
  if (!hasOpenssl)
    return
  dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-tls-'))

  try {
    execFileSync('openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      path.join(dir, 'key.pem'),
      '-out',
      path.join(dir, 'cert.pem'),
      '-days',
      '3',
      '-subj',
      '/CN=hh.test',
    ], { stdio: 'ignore' })
    execFileSync('openssl', [
      'genrsa',
      '-out',
      path.join(dir, 'other-key.pem'),
      '2048',
    ], { stdio: 'ignore' })

    cert = await fs.promises.readFile(path.join(dir, 'cert.pem'), 'utf8')
    key = await fs.promises.readFile(path.join(dir, 'key.pem'), 'utf8')
    otherKey = await fs.promises.readFile(path.join(dir, 'other-key.pem'), 'utf8')
  }
  catch (error) {
    // Not folded into the skip: openssl exists, so a failure here is a broken fixture.
    throw new Error(`could not generate a self-signed pair with hasOpenssl: ${String(error)}`)
  }
})

afterAll(async () => {
  if (dir.length > 0)
    await fs.promises.rm(dir, { recursive: true, force: true })
})

describe('tls pair validation', () => {
  it('rejects junk instead of writing it', () => {
    expect(validatePair('not a cert', key).ok).toBe(false)
    expect(validatePair('not a cert', key).error).toContain('certificate')
  })

  it.runIf(hasOpenssl)('reports a mismatched private key', () => {
    const result = validatePair(cert, otherKey)
    expect(result.ok).toBe(false)
    expect(result.error).toContain('does not match')
  })

  it.runIf(hasOpenssl)('accepts a matching, unexpired pair', () => {
    expect(validatePair(cert, key)).toEqual({ ok: true })
  })

  it.runIf(hasOpensslExplicitDates)('rejects a pair that is not valid yet', () => {
    const futureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-tls-future-'))
    try {
      execFileSync('openssl', [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        path.join(futureDir, 'key.pem'),
        '-out',
        path.join(futureDir, 'cert.pem'),
        '-subj',
        '/CN=hh.test',
        '-not_before',
        '20300101000000Z',
        '-not_after',
        '20300201000000Z',
      ], { stdio: 'ignore' })
      const futureCert = fs.readFileSync(path.join(futureDir, 'cert.pem'), 'utf8')
      const futureKey = fs.readFileSync(path.join(futureDir, 'key.pem'), 'utf8')

      const result = validatePair(futureCert, futureKey)
      expect(result.ok, 'a certificate browsers will refuse must not be accepted').toBe(false)
      expect(result.error).toContain('not valid until')

      const store = new TlsStore(path.join(futureDir, 'store'))
      expect(store.save(futureCert, futureKey).ok).toBe(false)
      expect(store.present, 'nothing may be written for a pair that is not valid yet').toBe(false)
    }
    finally {
      fs.rmSync(futureDir, { recursive: true, force: true })
    }
  })
})

describe('tls store', () => {
  it('reports nothing when disabled and nothing uploaded', async () => {
    const store = new TlsStore(path.join(dir, 'empty'))
    const status = store.status(false)
    expect(status.certPresent).toBe(false)
    expect(status.enabled).toBe(false)
    expect(status.error).toBeNull()
  })

  it('flags an enabled-but-empty configuration', async () => {
    const store = new TlsStore(path.join(dir, 'missing'))
    expect(store.status(true).error).toContain('no certificate')
  })

  it.runIf(hasOpenssl)('stores the pair with a private key that is not world readable', async () => {
    const store = new TlsStore(path.join(dir, 'stored'))

    expect(store.save(cert, key)).toEqual({ ok: true })
    expect(store.present).toBe(true)
    // NTFS stores no POSIX mode, so the 0600 assertion belongs to the POSIX platforms.
    if (process.platform !== 'win32')
      expect(fs.statSync(store.keyPath).mode & 0o777).toBe(0o600)
    expect(store.load()?.cert).toContain('BEGIN CERTIFICATE')
  })

  it.runIf(hasOpenssl)('describes the certificate for the settings page', async () => {
    const store = new TlsStore(path.join(dir, 'described'))
    store.save(cert, key)

    const status = store.status(true)
    expect(status.subject).toContain('hh.test')
    expect(status.keyMatches).toBe(true)
    expect(status.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
    expect(status.daysRemaining).toBeGreaterThan(0)
    expect(status.error).toBeNull()
  })

  it.runIf(hasOpensslExplicitDates)('reports a pair that is not valid yet, keeping the key verdict separate', () => {
    const futureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-tls-future-status-'))
    try {
      execFileSync('openssl', [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        path.join(futureDir, 'key.pem'),
        '-out',
        path.join(futureDir, 'cert.pem'),
        '-subj',
        '/CN=future.test',
        '-not_before',
        '20300101000000Z',
        '-not_after',
        '20300201000000Z',
      ], { stdio: 'ignore' })
      const store = new TlsStore(path.join(futureDir, 'store'))
      fs.mkdirSync(store.directory, { recursive: true })
      fs.writeFileSync(store.certPath, fs.readFileSync(path.join(futureDir, 'cert.pem')))
      fs.writeFileSync(store.keyPath, fs.readFileSync(path.join(futureDir, 'key.pem')))

      const status = store.status(true)
      expect(status.error, 'not-yet-valid is the reason to show').toContain('not valid until')
      expect(status.keyMatches, 'the key does match, and the UI should say so').toBe(true)
      expect(status.daysRemaining).toBeGreaterThan(0)
    }
    finally {
      fs.rmSync(futureDir, { recursive: true, force: true })
    }
  })

  it.runIf(hasOpenssl)('refuses to store a mismatched pair', async () => {
    const store = new TlsStore(path.join(dir, 'rejected'))
    const result = store.save(cert, otherKey)
    expect(result.ok).toBe(false)
    expect(store.present).toBe(false)
  })

  /** Written into the store's own paths, since save() refuses this pair by design. */
  it.runIf(hasOpenssl)('does not serve a pair whose key does not match', async () => {
    const store = new TlsStore(path.join(dir, 'unservable'))
    fs.mkdirSync(store.directory, { recursive: true })
    fs.writeFileSync(store.certPath, cert)
    fs.writeFileSync(store.keyPath, otherKey)

    expect(store.present, 'the files are there, so `present` is honest').toBe(true)
    expect(store.servable(), 'but they must not be handed to the server').toBeNull()
  })

  it.runIf(hasOpenssl)('reports a mismatched pair as an error, keeping the key verdict', () => {
    const store = new TlsStore(path.join(dir, 'status-mismatch'))
    fs.mkdirSync(store.directory, { recursive: true })
    fs.writeFileSync(store.certPath, cert)
    fs.writeFileSync(store.keyPath, otherKey)

    const status = store.status(true)
    expect(status.keyMatches).toBe(false)
    expect(status.error, 'a pair that will not be served must say why').toContain('does not match')
  })

  it.runIf(hasOpenssl)('serves a pair that does match', async () => {
    const store = new TlsStore(path.join(dir, 'servable'))
    store.save(cert, key)
    expect(store.servable()).toEqual({ cert: expect.stringContaining('BEGIN CERTIFICATE') as unknown as string, key: expect.any(String) as unknown as string })
  })

  it.runIf(hasOpenssl)('reuses its status between frames, and drops it on save and clear', () => {
    const store = new TlsStore(path.join(dir, 'status-cache'))
    store.save(cert, key)
    const first = store.status(true, 1_000_000)
    expect(store.status(true, 1_001_000), 'a frame a second later reuses the answer').toBe(first)
    expect(store.status(true, 1_010_000), 'past the window it is read again').not.toBe(first)

    store.clear()
    expect(store.status(true, 1_010_500).certPresent, 'a clear shows at once').toBe(false)
  })

  it.runIf(hasOpenssl)('clears both files', async () => {
    const store = new TlsStore(path.join(dir, 'cleared'))
    store.save(cert, key)
    store.clear()

    expect(store.present).toBe(false)
    expect(fs.existsSync(store.certPath)).toBe(false)
    expect(fs.existsSync(store.keyPath)).toBe(false)
  })
})
