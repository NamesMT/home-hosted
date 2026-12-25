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

/** Cleaned, masked, then cut: cutting first could leave part of a secret that no longer matches. */
export function safeLine(line: string, secrets: readonly string[]): string {
  let text = shown(line)
  for (const secret of maskable(secrets))
    text = text.replaceAll(secret, '***')
  // The cut may fall inside a surrogate pair.
  return text.length <= MAX_LINE_CHARS ? text : `${text.slice(0, MAX_LINE_CHARS).replace(/[\uD800-\uDBFF]$/, '')}…`
}

/** The last lines one deploy step printed, kept apart from the server's log, where other lines mix in. */
export class StepOutput {
  private lines: string[] = []

  push(line: string): void {
    // A colour reset or cursor move alone must not push a line out that a person can read.
    if (shown(line).length === 0)
      return
    this.lines.push(line)
    if (this.lines.length > MAX_LINES)
      this.lines.shift()
  }

  tail(secrets: readonly string[]): string[] {
    const lines = this.lines.map(line => safeLine(line, secrets))
    let bytes = lines.reduce((sum, line) => sum + Buffer.byteLength(line) + 1, 0)
    while (bytes > MAX_BYTES)
      bytes -= Buffer.byteLength(lines.shift()!) + 1
    return lines
  }
}
