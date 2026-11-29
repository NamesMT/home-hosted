import { Buffer } from 'node:buffer'
import fs from 'node:fs'

/**
 * Decodes a hand-editable state file as Windows editors save it: a UTF-8 BOM is stripped and
 * UTF-16 (what `>` produces in PowerShell) is decoded. Takes a `Buffer` because a `'utf8'` read
 * has already lost what tells them apart.
 */
export function decodeStateFile(bytes: Buffer): string {
  if (bytes.length >= 2) {
    if (bytes[0] === 0xFF && bytes[1] === 0xFE)
      return stripBom(bytes.subarray(2).toString('utf16le'))
    if (bytes[0] === 0xFE && bytes[1] === 0xFF) {
      // UTF-16BE: swap into LE, the only order Node decodes.
      const swapped = Buffer.from(bytes.subarray(2))
      swapped.swap16()
      return stripBom(swapped.toString('utf16le'))
    }
  }
  return stripBom(bytes.toString('utf8'))
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text
}

export function readStateFile(file: string): string {
  return decodeStateFile(fs.readFileSync(file))
}
