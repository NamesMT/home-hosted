import type { TlsStatus } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import { createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from '#src/helpers/atomic'
import { logger } from '#src/helpers/logger'
import { ensureStateDir } from '#src/helpers/paths'
import { errorMessage } from '#src/shared/error-message'

/** How long a `status()` answer is reused: it is read every frame; `save()`/`clear()` drop it at once. */
const STATUS_CACHE_MS = 5000

/** Stores an uploaded PEM pair (key 0600) and reports what it contains; it binds nothing itself. */
export class TlsStore {
  private cached: { cert: string, key: string } | null = null
  private cachedMtime = ''
  private statusCache: { at: number, enabled: boolean, status: TlsStatus } | null = null

  constructor(private readonly dir: string, private readonly name = 'control') {}

  get directory(): string {
    return this.dir
  }

  get certPath(): string {
    return path.join(this.dir, `${this.name}.crt.pem`)
  }

  get keyPath(): string {
    return path.join(this.dir, `${this.name}.key.pem`)
  }

  get present(): boolean {
    return fs.existsSync(this.certPath) && fs.existsSync(this.keyPath)
  }

  load(): { cert: string, key: string } | null {
    if (!this.present) {
      this.cached = null
      return null
    }

    const key = [this.certPath, this.keyPath].map((file) => {
      try {
        return `${fs.statSync(file).mtimeMs}`
      }
      catch {
        return 'x'
      }
    }).join(':')

    if (this.cached !== null && key === this.cachedMtime)
      return this.cached

    try {
      this.cached = {
        cert: fs.readFileSync(this.certPath, 'utf8'),
        key: fs.readFileSync(this.keyPath, 'utf8'),
      }
      this.cachedMtime = key
      return this.cached
    }
    catch {
      this.cached = null
      return null
    }
  }

  save(certificate: string, privateKey: string): { ok: boolean, error?: string } {
    const validation = validatePair(certificate, privateKey)
    if (!validation.ok)
      return { ok: false, error: validation.error }

    ensureStateDir(this.dir)
    writeFileAtomic(this.certPath, `${certificate.trimEnd()}\n`)
    writeFileAtomic(this.keyPath, `${privateKey.trimEnd()}\n`, { mode: 0o600 })
    this.cached = null
    this.cachedMtime = ''
    this.statusCache = null
    return { ok: true }
  }

  /**
   * The pair to serve, or `null`. `serve({ tls })` throws synchronously on a mismatched pair, before
   * `listen()` can catch it, so the pair is validated here where the answer is still recoverable.
   */
  servable(): { cert: string, key: string } | null {
    const pair = this.load()
    if (pair === null)
      return null
    const validation = validatePair(pair.cert, pair.key)
    if (!validation.ok) {
      logger.warn(`the stored TLS pair will not be served: ${validation.error ?? 'it is not usable'}`)
      return null
    }
    return pair
  }

  /** What a listener that starts now would speak: an enabled TLS with no pair to serve falls back to http. */
  protocol(enabled: boolean): 'http' | 'https' {
    return enabled && this.servable() !== null ? 'https' : 'http'
  }

  clear(): void {
    for (const file of [this.certPath, this.keyPath]) {
      try {
        fs.rmSync(file, { force: true })
      }
      catch {
        // Nothing to remove.
      }
    }
    this.cached = null
    this.statusCache = null
  }

  status(enabled: boolean, now = Date.now()): TlsStatus {
    const cache = this.statusCache
    if (cache !== null && cache.enabled === enabled && now >= cache.at && now - cache.at < STATUS_CACHE_MS)
      return cache.status
    const status = this.readStatus(enabled)
    this.statusCache = { at: now, enabled, status }
    return status
  }

  private readStatus(enabled: boolean): TlsStatus {
    const base: TlsStatus = {
      enabled,
      certPresent: this.present,
      subject: null,
      issuer: null,
      validFrom: null,
      validTo: null,
      daysRemaining: null,
      fingerprint: null,
      keyMatches: null,
      error: null,
    }

    if (!this.present) {
      return enabled ? { ...base, error: 'TLS is enabled but no certificate has been uploaded' } : base
    }

    const pair = this.load()
    if (pair === null)
      return { ...base, error: 'the stored certificate could not be read' }

    try {
      const x509 = new X509Certificate(pair.cert)
      const validTo = new Date(x509.validTo)
      const daysRemaining = Math.floor((validTo.getTime() - Date.now()) / 86_400_000)
      // Never via `validatePair`: a validity-window problem would read as a key mismatch.
      const keyMatches = publicKeysMatch(pair.cert, pair.key)
      return {
        ...base,
        subject: x509.subject.replace(/\n/g, ', '),
        issuer: x509.issuer.replace(/\n/g, ', '),
        validFrom: new Date(x509.validFrom).toISOString(),
        validTo: validTo.toISOString(),
        daysRemaining,
        fingerprint: x509.fingerprint256,
        keyMatches,
        // The same guards the upload path and `servable()` use, so a refused pair never reads as healthy.
        error: validityError(x509) ?? (keyMatches ? null : 'the private key does not match the certificate'),
      }
    }
    catch (error) {
      return { ...base, error: `invalid certificate: ${errorMessage(error)}` }
    }
  }
}

function validityError(x509: X509Certificate, now = Date.now()): string | null {
  if (new Date(x509.validFrom).getTime() > now)
    return `the certificate is not valid until ${x509.validFrom}`
  if (new Date(x509.validTo).getTime() < now)
    return `the certificate expired on ${x509.validTo}`
  return null
}

function publicKeysMatch(certificate: string, privateKey: string): boolean {
  const fromKey = createPublicKey(createPrivateKey(privateKey)).export({ type: 'spki', format: 'der' })
  const fromCert = new X509Certificate(certificate).publicKey.export({ type: 'spki', format: 'der' })
  return Buffer.from(fromKey).equals(Buffer.from(fromCert))
}

export function validatePair(certificate: string, privateKey: string): { ok: boolean, error?: string } {
  let x509: X509Certificate
  try {
    x509 = new X509Certificate(certificate)
  }
  catch (error) {
    return { ok: false, error: `certificate is not a valid PEM: ${errorMessage(error)}` }
  }

  try {
    if (!publicKeysMatch(certificate, privateKey))
      return { ok: false, error: 'the private key does not match the certificate' }
  }
  catch (error) {
    return { ok: false, error: `private key is not a valid PEM: ${errorMessage(error)}` }
  }

  // Both ends of the window: browsers refuse a `notBefore` in the future too.
  const invalid = validityError(x509)
  if (invalid !== null)
    return { ok: false, error: invalid }

  return { ok: true }
}
