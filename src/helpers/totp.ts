import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'

/** Time-based one-time codes (RFC 6238) as every authenticator app reads them: SHA-1, 6 digits, 30 seconds. */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const STEP_MS = 30_000
/** Steps accepted on either side of now, for a clock that is a little off. */
const DRIFT = 1

function toBase32(bytes: Uint8Array): string {
  let bits = ''
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0')
  return (bits.match(/.{1,5}/g) ?? []).map(group => ALPHABET[Number.parseInt(group.padEnd(5, '0'), 2)]).join('')
}

function fromBase32(text: string): Buffer {
  let bits = ''
  for (const character of text) {
    const value = ALPHABET.indexOf(character)
    if (value === -1)
      return Buffer.alloc(0)
    bits += value.toString(2).padStart(5, '0')
  }
  return Buffer.from((bits.match(/.{8}/g) ?? []).map(byte => Number.parseInt(byte, 2)))
}

/** 160 bits, the length the RFC recommends. */
export function newTotpSecret(): string {
  return toBase32(crypto.randomBytes(20))
}

function codeAt(key: Buffer, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const digest = crypto.createHmac('sha1', key).update(counter).digest()
  const offset = digest.at(-1)! & 0x0F
  return String((digest.readUInt32BE(offset) & 0x7FFFFFFF) % 1_000_000).padStart(6, '0')
}

/** The step whose code this is, or `null`. A caller refuses a step it has already accepted. */
export function totpStep(secret: string, code: string, now = Date.now()): number | null {
  const key = fromBase32(secret)
  if (key.length === 0 || !/^\d{6}$/.test(code))
    return null
  const current = Math.floor(now / STEP_MS)
  let found: number | null = null
  for (let step = Math.max(0, current - DRIFT); step <= current + DRIFT; step++) {
    if (crypto.timingSafeEqual(Buffer.from(codeAt(key, step)), Buffer.from(code)))
      found = step
  }
  return found
}

/** What the QR code holds. */
export function totpUri(secret: string, account: string, issuer: string): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?${new URLSearchParams({ secret, issuer }).toString().replaceAll('+', '%20')}`
}

const RECOVERY_CODES = 10

/** One-use codes for a lost phone: 80 random bits each, so a plain hash of one cannot be searched. */
export function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODES }, () => toBase32(crypto.randomBytes(10)).toLowerCase().match(/.{4}/g)!.join('-'))
}

/** The stored form of a recovery code, or `null` for what cannot be one. */
export function recoveryHash(code: string): string | null {
  const plain = code.toLowerCase().replace(/[^a-z0-9]/g, '')
  return plain.length === 16 ? crypto.createHash('sha256').update(plain).digest('hex') : null
}
