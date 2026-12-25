import type { TornLine } from '#src/services/log-buffer'
import { Buffer } from 'node:buffer'
import { plainText } from '#src/shared/plain-text'

const MAX_LINES = 15
const MAX_LINE_CHARS = 400
const MAX_BYTES = 4096
/** A shorter value would blank ordinary text; it stays visible. */
const MIN_SECRET_CHARS = 6

/** One line, as a terminal would leave it: no control sequences, and only what the last `\r` redraw shows. */
function shown(line: string): string {
  const redraws = line.split('\r').map(plainText).filter(text => text.trim().length > 0)
  return redraws.at(-1)?.trimEnd() ?? ''
}

/** Each line of a multi-line value on its own, because output is masked line by line; longest first. */
function maskable(secrets: readonly string[]): string[] {
  const parts = secrets.flatMap(value => value.split(/\r?\n/)).map(value => plainText(value).trim())
  return [...new Set(parts)].filter(value => value.length >= MIN_SECRET_CHARS).sort((a, b) => b.length - a.length)
}

/** `torn` says which ends can hold part of a secret, which no longer matches the whole value. */
export function maskSecrets(text: string, secrets: readonly string[], torn: TornLine = { start: false, end: false }): string {
  const found: Array<[from: number, to: number]> = []
  for (const secret of maskable(secrets)) {
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1))
      found.push([at, at + secret.length])
    for (let size = 1; size < secret.length; size++) {
      if (torn.start && text.startsWith(secret.slice(-size)))
        found.push([0, size])
      if (torn.end && text.endsWith(secret.slice(0, size)))
        found.push([text.length - size, text.length])
    }
  }
  // Values can overlap, and masking one first would leave the rest of the other.
  let masked = ''
  let end = 0
  for (const [from, to] of found.sort((a, b) => a[0] - b[0])) {
    if (from >= end)
      masked += `${text.slice(end, from)}***`
    end = Math.max(end, to)
  }
  return masked + text.slice(end)
}

/** Cleaned, masked, then cut: cutting first could leave part of a secret that no longer matches. */
export function safeLine(line: string, secrets: readonly string[]): string {
  return cut(maskSecrets(shown(line), secrets))
}

function cut(text: string): string {
  // The cut may fall inside a surrogate pair.
  return text.length <= MAX_LINE_CHARS ? text : `${text.slice(0, MAX_LINE_CHARS).replace(/[\uD800-\uDBFF]$/, '')}…`
}

/** The last lines one deploy step printed, kept apart from the server's log, where other lines mix in. */
export class StepOutput {
  private lines: Array<{ text: string, torn: TornLine }> = []

  push(text: string, torn: TornLine): void {
    // A colour reset or cursor move alone must not push a line out that a person can read.
    if (shown(text).length === 0)
      return
    this.lines.push({ text, torn })
    if (this.lines.length > MAX_LINES)
      this.lines.shift()
  }

  tail(secrets: readonly string[]): string[] {
    const lines = this.lines.map(({ text, torn }) => cut(`${torn.start ? '…' : ''}${maskSecrets(shown(text), secrets, torn)}`))
    let bytes = lines.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0)
    while (bytes > MAX_BYTES)
      bytes -= Buffer.byteLength(lines.shift()!) + 1
    return lines
  }
}
