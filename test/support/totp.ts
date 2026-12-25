import { createHmac } from 'node:crypto'

/** What an authenticator app shows, computed apart from the code under test. */
export function totpCode(secret: string, now = Date.now()): string {
  const bits = [...secret].map(character => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(character).toString(2).padStart(5, '0')).join('')
  const key = Uint8Array.from(bits.match(/.{8}/g) ?? [], byte => Number.parseInt(byte, 2))
  const counter = new DataView(new ArrayBuffer(8))
  counter.setBigUint64(0, BigInt(Math.floor(now / 30_000)))
  const digest = createHmac('sha1', key).update(new Uint8Array(counter.buffer)).digest()
  return String((digest.readUInt32BE(digest[19]! & 15) & 0x7FFFFFFF) % 1e6).padStart(6, '0')
}
