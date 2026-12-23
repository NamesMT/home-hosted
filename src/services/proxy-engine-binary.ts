import type { ProxyEngine } from '#src/providers/proxy'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { ensureStateDir } from '#src/helpers/paths'
import { errorMessage } from '#src/shared/error-message'
import { lazy } from '#src/shared/lazy'

/** The engine's executable: downloading it, asking what it is, and refusing one that changed. */

const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000

const ENGINE_COMMAND_TIMEOUT_MS = 10_000

/** The module the panel's DNS-01 configuration names; the engine must carry it. */
const DNS01_MODULE = 'dns.providers.acmeproxy'

/**
 * What the panel recorded when it installed the engine. `digest` (sha256) is checked before every
 * start; no record (no `engine.json`) means a custom build, which is not checked.
 */
const engineRecordSchema = lazy(() => type({
  'engine': 'string',
  'version': 'string',
  'source': '"downloaded" | "custom"',
  'url': 'string',
  'bytes': 'number',
  'installedAt': 'number',
  'digest?': '/^sha256:[0-9a-f]{64}$/',
}).onUndeclaredKey('reject'))
export type EngineRecord = typeof engineRecordSchema.infer

export class EngineBinary {
  /** The installed binary's modules, read once per process; an install clears it. */
  private moduleCache: Set<string> | null = null

  constructor(private readonly options: {
    binDir: string
    /** The configured engine; it throws for one this release does not know. */
    engine: () => ProxyEngine
    /** How long `version`/`list-modules` may take; overridden in tests. */
    commandTimeoutMs?: number
  }) {}

  private get engine(): ProxyEngine {
    return this.options.engine()
  }

  get path(): string {
    return path.join(this.options.binDir, this.engine.binaryName(process.platform))
  }

  installed(): boolean {
    try {
      return fs.statSync(this.path).isFile()
    }
    catch {
      return false
    }
  }

  readRecord(): EngineRecord | null {
    try {
      const parsed = engineRecordSchema(JSON.parse(fs.readFileSync(path.join(this.options.binDir, 'engine.json'), 'utf8')))
      return parsed instanceof type.errors ? null : parsed
    }
    catch {
      return null
    }
  }

  /**
   * Downloads a release from the engine's build service; an empty `version` asks for the current one.
   * Refused while the engine runs: Windows will not replace a running executable.
   */
  async install(version: string, isRunning: () => boolean): Promise<EngineRecord> {
    const engine = this.engine
    if (version.length > 0 && !/^v?\d+\.\d+\.\d[\w.+-]*$/.test(version)) {
      throw new DetailedError(`"${version}" is not a ${engine.info.label} version`, { statusCode: 400, code: 'INVALID_ENGINE_VERSION' })
    }
    if (isRunning()) {
      throw new DetailedError(`the ${engine.info.label} engine is still running — stop it before installing another build`, { statusCode: 409, code: 'ENGINE_BUSY' })
    }
    const download = engine.download({ platform: process.platform, arch: process.arch, version })
    if (download === null) {
      throw new DetailedError(`${engine.info.label} has no build for ${process.platform}/${process.arch}`, { statusCode: 400, code: 'UNSUPPORTED_PLATFORM' })
    }

    ensureStateDir(this.options.binDir, 0o700)
    // Keeps the binary's own extension, because it is run before the swap and Windows starts a `.exe`.
    const target = path.join(path.dirname(this.path), `download-${path.basename(this.path)}`)
    fs.rmSync(target, { force: true })

    const response = await fetch(download.url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
    if (!response.ok || response.body === null) {
      throw new DetailedError(`the ${engine.info.label} build service answered ${response.status}`, { statusCode: 502, code: 'ENGINE_DOWNLOAD_FAILED' })
    }
    // The binary is executed, so where it finally came from matters: a redirect may not leave https
    // or the build service's own host.
    if (!trustedDownload(response.url, download.url)) {
      throw new DetailedError(
        `the ${engine.info.label} download was redirected to ${response.url || 'an unknown address'}, which is not the build service over https — nothing was installed`,
        { statusCode: 502, code: 'ENGINE_DOWNLOAD_UNTRUSTED' },
      )
    }

    const handle = fs.openSync(target, 'w', 0o755)
    const hash = createHash('sha256')
    let bytes = 0
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        bytes += buffer.length
        hash.update(buffer)
        fs.writeSync(handle, buffer)
      }
    }
    catch (error) {
      // A download cut off halfway leaves nothing behind.
      fs.closeSync(handle)
      fs.rmSync(target, { force: true })
      throw new DetailedError(`the ${engine.info.label} download failed: ${errorMessage(error)}`, { statusCode: 502, code: 'ENGINE_DOWNLOAD_FAILED' })
    }
    fs.closeSync(handle)
    if (bytes === 0) {
      fs.rmSync(target, { force: true })
      throw new DetailedError(`the ${engine.info.label} build service returned an empty binary`, { statusCode: 502, code: 'ENGINE_DOWNLOAD_FAILED' })
    }

    if (process.platform !== 'win32')
      fs.chmodSync(target, 0o755)

    // Probed before the swap. The version is what the binary reports: the build service answers an
    // unknown version with its current release.
    const probed = await this.probeVersion(target)
    if (probed === null) {
      fs.rmSync(target, { force: true })
      throw new DetailedError(`the downloaded ${engine.info.label} build did not report a version, so the installed engine was kept`, { statusCode: 502, code: 'ENGINE_DOWNLOAD_FAILED' })
    }
    fs.renameSync(target, this.path)

    const record: EngineRecord = {
      engine: engine.info.id,
      version: probed,
      source: 'downloaded',
      url: download.url,
      bytes,
      installedAt: Date.now(),
      digest: `sha256:${hash.digest('hex')}`,
    }
    writeFileAtomic(path.join(this.options.binDir, 'engine.json'), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
    this.moduleCache = null
    return record
  }

  /** Runs the binary for its stdout with a deadline: an operator-supplied binary that never exits must not hang `start()`. */
  private runEngine(args: string[], timeoutMs: number, binary = this.path): Promise<string | null> {
    if (binary === this.path && !this.installed())
      return Promise.resolve(null)
    return new Promise<string | null>((resolve) => {
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      let output = ''
      let settled = false
      let timer: NodeJS.Timeout | undefined
      let killTimer: NodeJS.Timeout | undefined
      /** The escalation is cancelled by a real exit, never by `finish`. */
      const stopEscalation = (): void => {
        if (killTimer === undefined)
          return
        clearTimeout(killTimer)
        killTimer = undefined
      }
      const finish = (value: string | null): void => {
        if (settled)
          return
        settled = true
        if (timer !== undefined)
          clearTimeout(timer)
        resolve(value)
      }
      timer = setTimeout(() => {
        // SIGTERM, then SIGKILL; the escalation outlives `finish` on purpose.
        child.kill()
        killTimer = setTimeout(() => child.kill('SIGKILL'), 500)
        killTimer.unref()
        finish(null)
      }, timeoutMs)
      child.stdout?.on('data', (chunk: Buffer) => {
        output += chunk.toString('utf8')
      })
      child.on('error', () => {
        stopEscalation()
        finish(null)
      })
      child.on('exit', () => {
        stopEscalation()
        finish(output)
      })
    })
  }

  /** Runs `version` once and reports what the binary — the installed one unless named — actually is. */
  async probeVersion(binary = this.path): Promise<string | null> {
    const output = await this.runEngine(['version'], this.options.commandTimeoutMs ?? ENGINE_COMMAND_TIMEOUT_MS, binary)
    return output === null ? null : this.engine.parseVersion(output)
  }

  /** The modules the installed binary carries; an older build lacks ACMEProxy and fails inside the engine. */
  async installedModules(): Promise<Set<string> | null> {
    if (!this.installed())
      return null
    if (this.moduleCache !== null)
      return this.moduleCache
    const output = await this.runEngine(['list-modules'], this.options.commandTimeoutMs ?? ENGINE_COMMAND_TIMEOUT_MS)
    // No answer is not an empty answer: nothing is cached, so a later call retries.
    if (output === null)
      return null
    const modules = new Set(output.split('\n').map(line => line.trim()).filter(line => line.length > 0))
    this.moduleCache = modules
    return modules
  }

  /** Refuses a downloaded binary that changed since. Checked per start, never per frame: hashing is costly. */
  async assertIntegrity(): Promise<void> {
    const record = this.readRecord()
    if (record === null || record.source !== 'downloaded' || record.digest === undefined)
      return
    const actual = await fileDigest(this.path)
    if (actual === record.digest)
      return
    throw new DetailedError(
      `the installed ${this.engine.info.label} binary is not the one the panel downloaded — install the engine again, or delete ${path.join(this.options.binDir, 'engine.json')} to run it as a custom build`,
      { statusCode: 409, code: 'ENGINE_INTEGRITY' },
    )
  }

  async assertDns01Module(): Promise<void> {
    const modules = await this.installedModules()
    // An unreadable list is not evidence: the engine still gets its chance.
    if (modules === null || modules.has(DNS01_MODULE))
      return
    throw new DetailedError(
      `the installed ${this.engine.info.label} build has no ${DNS01_MODULE} module — update the engine to enable DNS-01`,
      { statusCode: 400, code: 'ENGINE_MODULE_NOT_INSTALLED' },
    )
  }
}

/** The final address after redirects is https on the requested host or a subdomain of it. */
function trustedDownload(finalUrl: string, requestedUrl: string): boolean {
  try {
    const final = new URL(finalUrl)
    const host = new URL(requestedUrl).hostname
    return final.protocol === 'https:' && (final.hostname === host || final.hostname.endsWith(`.${host}`))
  }
  catch {
    return false
  }
}

/** `sha256:<hex>` of a file, streamed. */
async function fileDigest(file: string): Promise<string | null> {
  const hash = createHash('sha256')
  try {
    for await (const chunk of fs.createReadStream(file))
      hash.update(chunk as Buffer)
  }
  catch {
    return null
  }
  return `sha256:${hash.digest('hex')}`
}
