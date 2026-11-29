import type { DdnsConfig } from '#src/shared/contracts'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { ddnsConfigSchema } from '#src/shared/contracts'

/** Decided at module load: `it.runIf`/`skipIf` evaluate at collection, so a `beforeAll` probe would always pass. */
export const hasOpenssl = ((): boolean => {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' })
    return true
  }
  catch {
    return false
  }
})()

/**
 * Whether `openssl req` accepts `-not_before`/`-not_after` (OpenSSL 3.2+).
 * Probed, not version-compared: macOS often ships LibreSSL.
 */
export const hasOpensslExplicitDates = ((): boolean => {
  if (!hasOpenssl)
    return false
  try {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-openssl-dates-'))
    try {
      execFileSync('openssl', [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        path.join(dir, 'k.pem'),
        '-out',
        path.join(dir, 'c.pem'),
        '-subj',
        '/CN=probe',
        '-not_before',
        '20300101000000Z',
        '-not_after',
        '20300201000000Z',
      ], { stdio: 'ignore' })
      return true
    }
    finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
  catch {
    return false
  }
})()

export const isPosix = process.platform !== 'win32'

/** Whether a usable docker daemon answers; `docker --version` succeeds with no daemon, so the server is probed. */
export const hasDocker = ((): boolean => {
  try {
    execFileSync('docker', ['version', '--format', '{{.Server.Version}}'], { stdio: 'ignore', timeout: 15_000 })
    return true
  }
  catch {
    return false
  }
})()

/** Whether the live tests' image is already present; checked, not pulled, so the suite never needs a registry. */
export const hasDockerTestImage = ((): boolean => {
  if (!hasDocker)
    return false
  try {
    execFileSync('docker', ['image', 'inspect', 'alpine:3.20'], { stdio: 'ignore', timeout: 10_000 })
    return true
  }
  catch {
    return false
  }
})()

/** Parses a DDNS config as the app does, throwing on a bad one (`instanceof type.errors`). */
export function parseDdnsConfig(input: unknown): DdnsConfig {
  const parsed = ddnsConfigSchema(input)
  if (parsed instanceof type.errors)
    throw new Error(parsed.summary)
  return parsed
}
