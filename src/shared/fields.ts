/** The textarea round-trips a server form needs: one entry per line, or `KEY=value` per line. */

/** Blank lines dropped, each entry trimmed. */
export function linesToArray(value: string): string[] {
  return value.split('\n').map(entry => entry.trim()).filter(entry => entry.length > 0)
}

export function envToText(env: Record<string, string>): string {
  return Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n')
}

/** A line with no `=`, or starting with one, is skipped rather than stored under an empty key. */
export function textToEnv(value: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const line of linesToArray(value)) {
    const separator = line.indexOf('=')
    if (separator <= 0)
      continue
    env[line.slice(0, separator).trim()] = line.slice(separator + 1).trim()
  }
  return env
}

/** `dependsOn`. */
export function commaList(value: string): string[] {
  return value.split(',').map(entry => entry.trim()).filter(entry => entry.length > 0)
}

/** A list edited one entry per line. Commas still separate, as the older comma-separated boxes did. */
export function listToArray(value: string): string[] {
  return value.split(/[\n,]/).map(entry => entry.trim()).filter(entry => entry.length > 0)
}

export function arrayToLines(values: readonly string[]): string {
  return values.join('\n')
}
