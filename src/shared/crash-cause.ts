/** Lines that are never the cause: a stack frame, the runtime's version banner, a caret marker. */
const NOISE = [/^\s+at\s/, /^Node\.js v\d/, /^\s*\^+\s*$/]

/**
 * The few stderr lines worth putting beside a crash, oldest first.
 *
 * Node prints the message, then the stack, then `Node.js v24…`, so the *last* line of stderr is
 * the banner and the line that names the cause sits above a dozen frames. Dropping the noise leaves
 * the message as the tail.
 */
export function crashExcerpt(lines: readonly string[] | undefined, max = 3): string[] {
  if (lines === undefined)
    return []
  const kept = lines.filter(line => line.trim().length > 0 && !NOISE.some(pattern => pattern.test(line)))
  return kept.slice(-max)
}
