import type { GlobalSettingsStore } from '#src/config/settings'
import type { ProxyCertificateState, ProxyCertificateView, ProxyConfig, ProxyRoute } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import { createHash, X509Certificate } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DetailedError } from '@namesmt/utils'
import { TlsStore } from '#src/services/tls'
import { errorMessage } from '#src/shared/error-message'
import { isPublicHost } from '#src/shared/proxy-form'

/** The certificate desk: every uploaded pair, what it covers, and why the engine refused one. */

const PROXY_ID = 'proxy'
/** How much of the engine log a failure scan reads: its end, never the whole (up to 100 MB) file. */
const LOG_TAIL_BYTES = 64 * 1024
/** How long a certificate snapshot is trusted; a pair saved or cleared here drops it at once. */
const CERT_SNAPSHOT_MS = 15_000

/** The certificate behind a name, as far as its end goes. */
export interface ServedCertificate {
  /** One per certificate: names that share it share this. */
  id: string
  /** Who renews it: the engine by itself, or a person. */
  source: 'engine' | 'uploaded' | 'panel'
  notAfter: number
  lifetimeMs: number
  /** What the engine last logged about obtaining or renewing it. */
  failure: string | null
}

interface CertSnapshot {
  at: number
  key: string
  days: number | null
  issued: Map<string, { notAfter: number, issuer: string }>
  /** The freshest issued certificate per name: the engine keeps an older CA's beside it until long after it expired. */
  freshest: Map<string, { notAfter: number, lifetimeMs: number }>
  local: Map<string, { notAfter: number, lifetimeMs: number }>
  views: ProxyCertificateView[]
  /** The last thing the engine logged about obtaining a certificate, per name. */
  failures: Map<string, string>
}

function namesOf(x509: X509Certificate): string[] {
  const names = new Set<string>()
  for (const part of (x509.subjectAltName ?? '').split(',')) {
    const trimmed = part.trim()
    if (!trimmed.toUpperCase().startsWith('DNS:'))
      continue
    const value = trimmed.slice(4).trim().toLowerCase()
    if (value.length > 0)
      names.add(value)
  }
  if (names.size === 0) {
    const cn = /CN=([^,\n]+)/.exec(x509.subject)?.[1]?.trim()
    if (cn !== undefined && cn.length > 0)
      names.add(cn.toLowerCase())
  }
  return [...names]
}

/** A `*.example.com` entry covers exactly one non-empty label; anything else is an exact, case-insensitive match. */
export function coversHost(hosts: readonly string[], host: string): boolean {
  const name = host.toLowerCase()
  return hosts.some((entry) => {
    if (entry === name)
      return true
    if (!entry.startsWith('*.'))
      return false
    const suffix = entry.slice(1)
    const label = name.slice(0, -suffix.length)
    return name.endsWith(suffix) && label.length > 0 && !label.includes('.')
  })
}

/** The pair that would serve this hostname: an exact SAN beats a wildcard; an unusable pair is no candidate. */
function pickCover(views: readonly ProxyCertificateView[], host: string): ProxyCertificateView | null {
  const usable = views.filter(entry => entry.present && entry.error === null)
  const name = host.toLowerCase()
  return usable.find(entry => entry.hosts.includes(name))
    ?? usable.find(entry => coversHost(entry.hosts, name))
    ?? null
}

/** Two thirds of the internal CA's lifetime, floored at a minute: renewing early is cheap, lapsing is not. */
function retryWindowMinutes(lifetimeMs: number): number {
  return Math.max(1, Math.round((lifetimeMs / 60_000) * (2 / 3)))
}

export interface CertificateDeskDeps {
  tlsDir: string
  logDir: string
  engineDir: string
  settings: GlobalSettingsStore
  /** The current proxy config; a thunk, because the service replaces it on every save. */
  config: () => ProxyConfig
  /** The service re-applies on the next tick; a pair change is what it watches for. */
  onChanged: () => void
}

export class CertificateDesk {
  private certCache: CertSnapshot | null = null
  /** The parsed failure map, keyed on the log's identity. */
  private failureCache: { stamp: string, failures: Map<string, string> } | null = null

  constructor(private readonly deps: CertificateDeskDeps) {}

  private get config(): ProxyConfig {
    return this.deps.config()
  }

  invalidate(): void {
    this.certCache = null
  }

  pairStore(id: string): TlsStore {
    return new TlsStore(this.deps.tlsDir, id)
  }

  saveCertificate(id: string, label: string, certificate: string, privateKey: string): { ok: boolean, error?: string } {
    const saved = this.pairStore(id).save(certificate, privateKey)
    if (!saved.ok)
      return saved

    const certificates = this.config.certificates.some(entry => entry.id === id)
      ? this.config.certificates.map(entry => (entry.id === id ? { ...entry, label } : entry))
      : [...this.config.certificates, { id, label }]
    this.deps.settings.updateProxy({ certificates })
    this.invalidate()
    this.deps.onChanged()
    return { ok: true }
  }

  /** Refused while a route still serves the pair, or the engine would keep a certificate the panel dropped. */
  clearCertificate(id: string): void {
    const pair = this.certificateViews().find(entry => entry.id === id)
    const holders = this.config.routes.filter(route => route.tls === 'manual' && pair !== undefined && coversHost(pair.hosts, route.host))
    if (holders.length > 0) {
      throw new DetailedError(
        `that certificate is still served by ${holders.map(route => `"${route.id}"`).join(', ')} — set those routes to another TLS mode first`,
        { statusCode: 400, code: 'PROXY_TLS_IN_USE', detail: { routes: holders.map(route => route.id) } },
      )
    }
    this.pairStore(id).clear()
    this.deps.settings.updateProxy({ certificates: this.config.certificates.filter(entry => entry.id !== id) })
    this.invalidate()
    this.deps.onChanged()
  }

  certificateViews(): ProxyCertificateView[] {
    return this.certSnapshot().views
  }

  /**
   * Keyed on the config alone, so an edit shows on the next read without touching the disk; a pair
   * replaced by hand shows when the snapshot expires.
   */
  private certKey(): string {
    return [
      ...this.config.certificates.map(entry => `${entry.id}:${entry.label}`),
      ...this.config.routes.map(route => `${route.id}:${route.host}:${route.tls}:${route.enabled}`),
    ].join('|')
  }

  /** The certificate store and the engine log's failures, read once per `CERT_SNAPSHOT_MS`: the frame asks per route. */
  certSnapshot(): CertSnapshot {
    const key = this.certKey()
    if (this.certCache !== null && this.certCache.key === key && Date.now() - this.certCache.at < CERT_SNAPSHOT_MS)
      return this.certCache
    const views = this.readCertificateViews()
    const { issued, freshest } = this.readIssuedCertificates()
    const local = this.readLocalCertificates()
    const values = [...issued.values()]
    const soonest = values.length === 0 ? null : Math.min(...values.map(entry => entry.notAfter))
    this.certCache = {
      at: Date.now(),
      key,
      days: soonest === null ? null : Math.floor((soonest - Date.now()) / 86_400_000),
      issued,
      freshest,
      local,
      views,
      failures: this.readObtainFailures(),
    }
    return this.certCache
  }

  /**
   * The uploaded pairs, tagged with a content fingerprint: the engine loads them by path, so a pair
   * replaced in place must still change the configuration.
   */
  manualPairs(): Array<{ certificate: string, key: string, tags: string[] }> {
    if (!this.config.routes.some(route => route.tls === 'manual'))
      return []
    return this.certificateViews()
      .filter(entry => entry.present && entry.error === null)
      .map(entry => this.pairStore(entry.id))
      .flatMap((store) => {
        const pair = store.load()
        if (pair === null)
          return []
        const fingerprint = createHash('sha256').update(pair.cert).update('\0').update(pair.key).digest('hex')
        return [{ certificate: store.certPath, key: store.keyPath, tags: [`hh-sha256-${fingerprint}`] }]
      })
  }

  bestCover(host: string): ProxyCertificateView | null {
    return pickCover(this.certificateViews(), host)
  }

  private readCertificateViews(): ProxyCertificateView[] {
    const views = this.config.certificates.map((entry) => {
      const store = this.pairStore(entry.id)
      const base: ProxyCertificateView = {
        id: entry.id,
        label: entry.label,
        present: store.present,
        used: false,
        subject: null,
        issuer: null,
        validTo: null,
        daysRemaining: null,
        hosts: [],
        error: store.present ? null : 'the pair is not on disk',
      }
      const pair = store.load()
      if (pair === null)
        return base
      try {
        const x509 = new X509Certificate(pair.cert)
        const validTo = new Date(x509.validTo)
        return {
          ...base,
          subject: x509.subject.replace(/\n/g, ', '),
          issuer: x509.issuer.replace(/\n/g, ', '),
          validTo: validTo.toISOString(),
          daysRemaining: Math.floor((validTo.getTime() - Date.now()) / 86_400_000),
          hosts: namesOf(x509),
          error: store.status(true).error,
        }
      }
      catch (error) {
        return { ...base, error: `unreadable certificate: ${errorMessage(error)}` }
      }
    })

    // Two pairs can cover one name and the engine serves one, so mark which; the rest read as unused.
    const wanted = new Set<string>()
    for (const route of this.config.routes.filter(entry => entry.tls === 'manual')) {
      const best = pickCover(views, route.host)
      if (best !== null)
        wanted.add(best.id)
    }
    return views.map(entry => ({ ...entry, used: wanted.has(entry.id) }))
  }

  certificateFor(route: ProxyRoute): { state: ProxyCertificateState, message: string | null, retryInMinutes?: number } {
    if (route.tls === 'off')
      return { state: 'off', message: null }

    if (route.tls === 'manual') {
      const best = this.bestCover(route.host)
      if (best !== null)
        return { state: 'uploaded', message: best.label.length > 0 ? best.label : best.id }

      const covering = this.certificateViews().find(entry => entry.present && coversHost(entry.hosts, route.host))
      return {
        state: 'failed',
        message: covering === undefined
          ? `no uploaded certificate covers ${route.host}`
          : `${covering.error ?? 'the uploaded certificate cannot be used'} — upload a valid pair for ${route.host}`,
      }
    }

    if (!isPublicHost(route.host)) {
      // Local only once the engine's CA has actually issued the leaf: readiness decides between the
      // redirect and the notice page, so claiming it early redirects into a failing handshake.
      if (this.localCertificates().has(route.host.toLowerCase()))
        return { state: 'local', message: 'signed by the engine\'s own CA' }
      const refusal = this.obtainFailures().get(route.host.toLowerCase())
      return refusal === undefined
        ? { state: 'pending', message: 'the engine is issuing its own certificate' }
        : { state: 'failed', message: refusal }
    }

    const issued = this.issuedCertificates().get(route.host.toLowerCase())
    if (issued !== undefined)
      return { state: 'issued', message: `expires in ${Math.floor((issued.notAfter - Date.now()) / 86_400_000)} days` }

    const failure = this.obtainFailures().get(route.host.toLowerCase())

    // The engine fell back to its own CA: served, but not by a trusted issuer.
    const local = this.localCertificates().get(route.host.toLowerCase())
    if (local !== undefined) {
      return {
        state: 'fallback',
        message: failure ?? 'the CA has not issued for this name',
        retryInMinutes: retryWindowMinutes(local.lifetimeMs),
      }
    }

    return failure === undefined
      ? { state: 'pending', message: 'the engine is waiting for a certificate' }
      : { state: 'failed', message: failure }
  }

  /**
   * Each enabled route's name with the certificate behind it, `null` while it has none. The engine's own
   * CA is left out: its certificates last hours and renew constantly.
   */
  servedCertificates(): Map<string, ServedCertificate | null> {
    const served = new Map<string, ServedCertificate | null>()
    // The engine loads every uploaded pair once a route uses one, and then manages no name those cover.
    const uploadedLoaded = this.config.routes.some(route => route.tls === 'manual')
    for (const route of this.config.routes) {
      const name = route.host.toLowerCase()
      if (!route.enabled || route.tls === 'off' || (route.tls !== 'manual' && !isPublicHost(route.host)))
        continue
      if ((served.get(name) ?? null) === null)
        served.set(name, route.tls === 'manual' || (uploadedLoaded && this.bestCover(name) !== null) ? this.uploadedFor(name) : this.issuedFor(name))
    }
    return served
  }

  /** The usable pair, else the one that expired last: an expired pair is no candidate, yet it is the news. */
  private uploadedFor(name: string): ServedCertificate | null {
    const pair = this.bestCover(name) ?? this.certificateViews()
      .filter(entry => entry.validTo !== null && Date.parse(entry.validTo) < Date.now() && coversHost(entry.hosts, name))
      .sort((a, b) => Date.parse(b.validTo!) - Date.parse(a.validTo!))[0]
    const { validFrom, validTo } = pair === undefined ? { validFrom: null, validTo: null } : this.pairStore(pair.id).status(true)
    if (pair === undefined || validFrom === null || validTo === null)
      return null
    const notAfter = Date.parse(validTo)
    return { id: `uploaded:${pair.id}`, source: 'uploaded', notAfter, lifetimeMs: notAfter - Date.parse(validFrom), failure: null }
  }

  private issuedFor(name: string): ServedCertificate | null {
    const issued = this.certSnapshot().freshest.get(name)
    return issued === undefined ? null : { id: `engine:${name}`, source: 'engine', ...issued, failure: this.obtainFailures().get(name) ?? null }
  }

  private issuedCertificates(): Map<string, { notAfter: number, issuer: string }> {
    return this.certSnapshot().issued
  }

  private localCertificates(): Map<string, { notAfter: number, lifetimeMs: number }> {
    return this.certSnapshot().local
  }

  /** The engine's own CA certificates; a public name here means the CA refused and the engine fell back. */
  private readLocalCertificates(): Map<string, { notAfter: number, lifetimeMs: number }> {
    const found = new Map<string, { notAfter: number, lifetimeMs: number }>()
    const root = path.join(this.deps.engineDir, 'data', 'certificates', 'local')
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(root, { withFileTypes: true })
    }
    catch {
      return found
    }
    for (const entry of entries) {
      if (!entry.isDirectory())
        continue
      try {
        const x509 = new X509Certificate(fs.readFileSync(path.join(root, entry.name, `${entry.name}.crt`)))
        const notAfter = new Date(x509.validTo).getTime()
        const notBefore = new Date(x509.validFrom).getTime()
        for (const host of namesOf(x509))
          found.set(host, { notAfter, lifetimeMs: Math.max(0, notAfter - notBefore) })
      }
      catch {
        // Not a PEM we can read; it is not evidence about any certificate.
      }
    }
    return found
  }

  private readIssuedCertificates(): Pick<CertSnapshot, 'issued' | 'freshest'> {
    const found: CertSnapshot['issued'] = new Map()
    const freshest: CertSnapshot['freshest'] = new Map()
    const root = path.join(this.deps.engineDir, 'data', 'certificates')
    const walk = (dir: string, inside: boolean): void => {
      let entries: fs.Dirent[]
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true })
      }
      catch {
        return
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          // The engine's own CA renews constantly; only public issuance is reported.
          if (!inside && entry.name === 'local')
            continue
          walk(full, true)
          continue
        }
        if (!entry.name.endsWith('.crt'))
          continue
        try {
          const x509 = new X509Certificate(fs.readFileSync(full))
          const info = { notAfter: new Date(x509.validTo).getTime(), issuer: x509.issuer.replace(/\n/g, ', ') }
          for (const host of namesOf(x509)) {
            const known = found.get(host)
            if (known === undefined || info.notAfter < known.notAfter)
              found.set(host, info)
            if (info.notAfter > (freshest.get(host)?.notAfter ?? 0))
              freshest.set(host, { notAfter: info.notAfter, lifetimeMs: info.notAfter - new Date(x509.validFrom).getTime() })
          }
        }
        catch {
          // Not a PEM we can read; it is not evidence about any certificate.
        }
      }
    }
    walk(root, false)
    return { issued: found, freshest }
  }

  private obtainFailures(): Map<string, string> {
    return this.certSnapshot().failures
  }

  /**
   * The last thing the engine logged about obtaining a certificate, per name (Caddy has no admin endpoint
   * for failures), from the log's last `LOG_TAIL_BYTES`. Memoised on `ino` + mtime + size: rotation can
   * replace the file within the same millisecond.
   */
  private readObtainFailures(): Map<string, string> {
    const file = path.join(this.deps.logDir, `${PROXY_ID}.log`)
    let fd: number
    try {
      fd = fs.openSync(file, 'r')
    }
    catch {
      // Not cached: the engine may write the log a moment from now.
      this.failureCache = null
      return new Map()
    }
    try {
      const stats = fs.fstatSync(fd)
      const stamp = `${stats.ino}:${stats.mtimeMs}:${stats.size}`
      if (this.failureCache !== null && this.failureCache.stamp === stamp)
        return this.failureCache.failures
      const start = Math.max(0, stats.size - LOG_TAIL_BYTES)
      const buffer = Buffer.alloc(stats.size - start)
      const read = fs.readSync(fd, buffer, 0, buffer.length, start)
      let text = buffer.subarray(0, read).toString('utf8')
      // Started mid-file: the first line is a fragment.
      if (start > 0)
        text = text.slice(text.indexOf('\n') + 1)
      const failures = this.parseFailures(text)
      this.failureCache = { stamp, failures }
      return failures
    }
    catch {
      return new Map()
    }
    finally {
      fs.closeSync(fd)
    }
  }

  private parseFailures(text: string): Map<string, string> {
    const failures = new Map<string, string>()
    for (const line of text.trimEnd().split('\n').slice(-400)) {
      let inner: Record<string, unknown>
      try {
        const outer = JSON.parse(line) as { text?: string }
        inner = JSON.parse(outer.text ?? '') as Record<string, unknown>
      }
      catch {
        continue
      }
      const identifier = typeof inner.identifier === 'string' ? inner.identifier.toLowerCase() : null
      if (identifier === null)
        continue
      if ((inner.logger === 'tls.obtain' || inner.logger === 'tls.renew') && typeof inner.error === 'string')
        failures.set(identifier, inner.error)
      // Only a CA issuance clears a failure: the engine's own CA answering is the fallback itself.
      if ((inner.msg === 'certificate obtained successfully' || inner.msg === 'certificate renewed successfully') && inner.issuer !== 'local')
        failures.delete(identifier)
    }
    return failures
  }
}
