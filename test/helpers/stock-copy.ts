import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Resolves a stock catalog key to its English message, so panel tests pin the wording a person reads. */
const root = fileURLToPath(new URL('../..', import.meta.url))
const englishFile = path.join(root, 'uis', 'stock', 'i18n', 'generated', 'en.json')

type Message = string | Record<string, string>

function loadEnglish(): Record<string, Message> {
  if (!fs.existsSync(englishFile)) {
    throw new Error(`${path.relative(root, englishFile)} is missing — run \`pnpm run build:locales\``)
  }
  return JSON.parse(fs.readFileSync(englishFile, 'utf8')) as Record<string, Message>
}

const english = loadEnglish()

/** Throws on an unknown key: `undefined` against a loose matcher would pass. */
export function stockCopy(key: string, params: Record<string, string> = {}): string {
  const message = english[key]
  if (message === undefined)
    throw new Error(`no English catalog entry for "${key}" — uis/stock/i18n/sheets/`)
  if (typeof message !== 'string') {
    const other = message.other
    if (other === undefined)
      throw new Error(`"${key}" is a plural entry with no "other" form`)
    return interpolate(other, params)
  }
  return interpolate(message, params)
}

export function stockCopyEntries(): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const [key, message] of Object.entries(english))
    out.push([key, typeof message === 'string' ? message : (message.other ?? '')])
  return out
}

function interpolate(template: string, params: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, name: string) => params[name] ?? match)
}
