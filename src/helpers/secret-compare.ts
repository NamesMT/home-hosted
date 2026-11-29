import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'

/**
 * Compares two secrets in constant time. Length is checked first because `timingSafeEqual` throws on
 * a mismatch; the length is not secret here.
 */
export function secretEqual(actual: string, expected: string): boolean {
  const left = Buffer.from(actual, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  if (left.length !== right.length || left.length === 0)
    return false
  return crypto.timingSafeEqual(left, right)
}
